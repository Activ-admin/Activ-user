import { Prisma, PrismaClient } from "@prisma/client";

export const RECOVERY_CAPTURE_EVENT_IDS = [
  "c0b7cb78-03d5-4d4f-98e0-ba4d8fbb581d",
  "e314a90a-c9c5-4c4e-9b25-4edd8237e19c",
  "1648e6d3-3ee4-4e7c-9e31-0f9f61d12ba5",
  "d71d787c-7f17-4701-8d08-11df670712c1",
] as const;

export const RECOVERY_CANCELLATION_EVENT_ID =
  "7468879c-4d52-4891-805c-a5441162c3e1" as const;

const EXPECTED_CAPTURE_ERROR = "Invalid immutable booking financial snapshot";
const EXPECTED_CANCELLATION_ERROR =
  "Unsupported financial event CANCELLATION_ADJUSTMENT";

type RecoveryPhase = "captures" | "cancellation";

type RecoveryRow = {
  id: string;
  source_event_key: string;
  event_type: string;
  booking_id: string | null;
  payment_id: string | null;
  status: string;
  attempt_count: number;
  last_error: string | null;
  journal_exists: boolean;
  refund_count: bigint;
  allocation_count: bigint;
  payout_count: bigint;
};

export type RecoveryPlan = {
  phase: RecoveryPhase;
  dryRun: boolean;
  ids: string[];
  rows: Array<{
    id: string;
    eventType: string;
    status: string;
    action: "REQUEUE" | "MARK_PROCESSED" | "NOOP" | "BLOCKED";
    reason: string;
    journalExists: boolean;
    refundCount: string;
    allocationCount: string;
    payoutCount: string;
  }>;
};

export type RecoveryConfig = {
  cancellationAccountingEnabled?: string;
  cancellationGstReversalEnabled?: string;
  cancellationSubsidyReversalEnabled?: string;
};

function idsForPhase(phase: RecoveryPhase): readonly string[] {
  return phase === "captures"
    ? RECOVERY_CAPTURE_EVENT_IDS
    : [RECOVERY_CANCELLATION_EVENT_ID];
}

function isApprovedCancellationConfig(config: RecoveryConfig): boolean {
  return (
    config.cancellationAccountingEnabled === "true" &&
    config.cancellationGstReversalEnabled === "true" &&
    config.cancellationSubsidyReversalEnabled === "true"
  );
}

export function buildRecoveryPlan(
  rows: RecoveryRow[],
  phase: RecoveryPhase,
  dryRun: boolean,
  config: RecoveryConfig = {},
): RecoveryPlan {
  const ids = [...idsForPhase(phase)];
  const byId = new Map(rows.map((row) => [row.id, row]));
  const missing = ids.filter((id) => !byId.has(id));
  if (missing.length > 0)
    throw new Error(`Recovery event ID not found: ${missing.join(", ")}`);

  if (phase === "cancellation" && !isApprovedCancellationConfig(config)) {
    return {
      phase,
      dryRun,
      ids,
      rows: ids.map((id) => {
        const row = byId.get(id)!;
        return {
          id,
          eventType: row.event_type,
          status: row.status,
          action: "BLOCKED" as const,
          reason:
            "Cancellation recovery requires explicit approval of accounting, GST reversal and subsidy reversal flags",
          journalExists: row.journal_exists,
          refundCount: row.refund_count.toString(),
          allocationCount: row.allocation_count.toString(),
          payoutCount: row.payout_count.toString(),
        };
      }),
    };
  }

  const expectedType =
    phase === "captures" ? "PAYMENT_CAPTURED" : "CANCELLATION_ADJUSTMENT";
  const expectedError =
    phase === "captures" ? EXPECTED_CAPTURE_ERROR : EXPECTED_CANCELLATION_ERROR;

  return {
    phase,
    dryRun,
    ids,
    rows: ids.map((id) => {
      const row = byId.get(id)!;
      if (row.event_type !== expectedType)
        throw new Error(`${id} is ${row.event_type}, expected ${expectedType}`);
      if (row.journal_exists)
        return {
          id,
          eventType: row.event_type,
          status: row.status,
          action: row.status === "PROCESSED" ? ("NOOP" as const) : ("MARK_PROCESSED" as const),
          reason: "The unique source_event_key already has a journal; no journal will be inserted",
          journalExists: true,
          refundCount: row.refund_count.toString(),
          allocationCount: row.allocation_count.toString(),
          payoutCount: row.payout_count.toString(),
        };
      if (row.status === "PROCESSED")
        throw new Error(`${id} is PROCESSED without its required journal`);
      if (row.status !== "FAILED")
        throw new Error(`${id} is ${row.status}, expected FAILED`);
      if (row.attempt_count < 10)
        throw new Error(`${id} has only ${row.attempt_count} attempts; refusing recovery`);
      if (row.last_error !== expectedError)
        throw new Error(`${id} has an unexpected failure reason`);
      return {
        id,
        eventType: row.event_type,
        status: row.status,
        action: "REQUEUE" as const,
        reason: "Allowlisted exhausted event; preserve source_event_key and let the worker create the journal",
        journalExists: false,
        refundCount: row.refund_count.toString(),
        allocationCount: row.allocation_count.toString(),
        payoutCount: row.payout_count.toString(),
      };
    }),
  };
}

function sqlIds(ids: readonly string[]) {
  return Prisma.join(ids.map((id) => Prisma.sql`${id}::uuid`));
}

export async function recoverFinancialEvents(
  prisma: PrismaClient,
  phase: RecoveryPhase,
  apply: boolean,
  config: RecoveryConfig = {},
): Promise<RecoveryPlan> {
  const ids = idsForPhase(phase);
  const rows = await prisma.$queryRaw<RecoveryRow[]>(Prisma.sql`
    SELECT e.id::text, e.source_event_key, e.event_type, e.booking_id::text,
      e.payment_id::text, e.status, e.attempt_count, e.last_error,
      EXISTS (
        SELECT 1 FROM financial_journal_entries j
        WHERE j.source_event_key = e.source_event_key
      ) AS journal_exists,
      (SELECT count(*) FROM refunds r WHERE r.booking_id = e.booking_id) AS refund_count,
      (SELECT count(*) FROM settlement_allocations a WHERE a.booking_id = e.booking_id) AS allocation_count,
      (SELECT count(*) FROM payout_attempts p
       JOIN settlement_batches b ON b.id = p.batch_id
       JOIN settlement_allocations a ON a.batch_id = b.id
       WHERE a.booking_id = e.booking_id) AS payout_count
    FROM financial_events e
    WHERE e.id IN (${sqlIds(ids)})
  `);
  const plan = buildRecoveryPlan(rows, phase, !apply, config);
  if (!apply) return plan;

  await prisma.$transaction(async (tx) => {
    for (const item of plan.rows) {
      if (item.action === "NOOP") continue;
      const locked = await tx.$queryRaw<RecoveryRow[]>(Prisma.sql`
        SELECT e.id::text, e.source_event_key, e.event_type, e.booking_id::text,
          e.payment_id::text, e.status, e.attempt_count, e.last_error,
          EXISTS (SELECT 1 FROM financial_journal_entries j
            WHERE j.source_event_key = e.source_event_key) AS journal_exists,
          0::bigint AS refund_count, 0::bigint AS allocation_count,
          0::bigint AS payout_count
        FROM financial_events e WHERE e.id = ${item.id}::uuid FOR UPDATE
      `);
      const current = locked[0];
      if (!current) throw new Error(`Recovery event disappeared: ${item.id}`);
      if (current.journal_exists) {
        await tx.$executeRaw(Prisma.sql`
          UPDATE financial_events SET status = 'PROCESSED', processed_at = COALESCE(processed_at, now()),
            lease_expires_at = NULL, claim_token = NULL, last_error = NULL
          WHERE id = ${item.id}::uuid
        `);
        continue;
      }
      if (current.status !== "FAILED" || current.attempt_count < 10)
        throw new Error(`Recovery state changed for ${item.id}; aborting transaction`);
      await tx.$executeRaw(Prisma.sql`
        UPDATE financial_events SET status = 'PENDING', attempt_count = 0,
          next_attempt_at = now(), lease_expires_at = NULL, claim_token = NULL,
          last_error = NULL, processed_at = NULL
        WHERE id = ${item.id}::uuid AND status = 'FAILED' AND attempt_count >= 10
      `);
    }
  });
  return plan;
}
