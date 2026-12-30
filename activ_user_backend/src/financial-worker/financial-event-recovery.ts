import { Prisma, PrismaClient } from "@prisma/client";
import { createHash, randomUUID } from "node:crypto";
import {
  unknownPayoutEvidenceFingerprint,
  type UnknownPayoutEvidence,
} from "../payments/unknown-payout-evidence";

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
const LEGACY_APPROVAL_BLOCKED_CANCELLATION_ERROR =
  "Commission GST reversal requires statutory approval";
const HISTORICAL_TEST_PAYOUT_EXCEPTION_ID = "f4947ae8-14b3-42c6-ae43-570bd97d678a";
const HISTORICAL_TEST_PAYOUT_EXCEPTION_KEY =
  "unknown-payout:RAZORPAYX_TEST:pout_SrXneGxk8dPzb5";
const HISTORICAL_TEST_PAYOUT_ID = "pout_SrXneGxk8dPzb5";

type RecoveryPhase = "captures" | "cancellation";

type JournalVerificationEvent = Pick<RecoveryRow, "id" | "source_event_key" | "event_type" | "booking_id" | "payment_id"> & {
  refund_id?: string | null;
};

type QueryExecutor = Pick<PrismaClient, "$queryRaw">;

/**
 * Verifies the journal contract for an event. Existence alone is not evidence
 * that the event was posted: source identity, event type, linked business
 * objects, currency, balanced postings and required posting families are all
 * checked before an event can be marked processed.
 */
export async function verifyFinancialJournal(
  tx: QueryExecutor,
  event: JournalVerificationEvent,
): Promise<{ valid: boolean; reason?: string; exists: boolean }> {
  const journals = await tx.$queryRaw<Array<{
    id: string;
    event_type: string;
    booking_id: string | null;
    payment_id: string | null;
    refund_id: string | null;
    currency: string;
    payment_currency: string | null;
    posting_count: bigint;
    total: bigint;
    accounts: string[] | null;
  }>>(Prisma.sql`
    SELECT j.id::text, j.event_type, j.booking_id::text, j.payment_id::text,
      j.refund_id::text, j.currency, pay.currency payment_currency,
      count(p.id)::bigint posting_count,
      COALESCE(sum(p.amount_paise), 0)::bigint total,
      array_agg(DISTINCT p.account) FILTER (WHERE p.account IS NOT NULL) accounts
    FROM financial_journal_entries j
    LEFT JOIN payments pay ON pay.id = j.payment_id
    LEFT JOIN financial_postings p ON p.journal_entry_id = j.id
    WHERE j.source_event_key = ${event.source_event_key}
    GROUP BY j.id, j.event_type, j.booking_id, j.payment_id, j.refund_id, j.currency, pay.currency
  `);
  const journal = journals[0];
  if (event.event_type === "CANCELLATION_ADJUSTMENT") {
    const components = await tx.$queryRaw<Array<{
      id: string;
      posting_count: bigint;
      total: bigint;
      accounts: string[] | null;
    }>>(Prisma.sql`
      SELECT j.id::text, count(p.id)::bigint posting_count,
        COALESCE(sum(p.amount_paise), 0)::bigint total,
        array_agg(DISTINCT p.account) FILTER (WHERE p.account IS NOT NULL) accounts
      FROM financial_journal_entries j
      LEFT JOIN financial_postings p ON p.journal_entry_id = j.id
      WHERE j.source_event_key LIKE ${`${event.source_event_key}:%`}
        AND j.event_type = 'CANCELLATION_ADJUSTMENT'
      GROUP BY j.id
    `);
    if (components.length === 0)
      return { valid: false, reason: "No cancellation adjustment components", exists: false };
    if (components.some((component) => component.posting_count < 2n || component.total !== 0n))
      return { valid: false, reason: "Cancellation component postings are incomplete or unbalanced", exists: true };
    if (!components.some((component) => (component.accounts ?? []).includes("PARTNER_ENTITLEMENT")))
      return { valid: false, reason: "Partner cancellation reversal component is missing", exists: true };
    return { valid: true, exists: true };
  }
  if (!journal) return { valid: false, reason: "Journal is missing", exists: false };
  const expectedType = event.event_type;
  if (journal.event_type !== expectedType)
    return { valid: false, reason: `Journal event type is ${journal.event_type}`, exists: true };
  if (event.booking_id && journal.booking_id !== event.booking_id)
    return { valid: false, reason: "Journal booking identity does not match event", exists: true };
  if (event.payment_id && journal.payment_id !== event.payment_id)
    return { valid: false, reason: "Journal payment identity does not match event", exists: true };
  if (event.refund_id && journal.refund_id !== event.refund_id)
    return { valid: false, reason: "Journal refund identity does not match event", exists: true };
  if (journal.payment_currency && journal.currency !== journal.payment_currency)
    return { valid: false, reason: "Journal currency does not match payment currency", exists: true };
  if (journal.posting_count < 2n || journal.total !== 0n)
    return { valid: false, reason: "Journal postings are incomplete or unbalanced", exists: true };
  const accounts = new Set(journal.accounts ?? []);
  if (event.event_type === "PAYMENT_CAPTURED" &&
      (!accounts.has("CUSTOMER_COLLECTION") || !accounts.has("PARTNER_GROSS")))
    return { valid: false, reason: "Capture journal is missing collection or partner gross postings", exists: true };
  if (event.event_type === "REFUND_PROCESSED" &&
      (!accounts.has("CUSTOMER_COLLECTION") || !accounts.has("REFUND_ADJUSTMENT")))
    return { valid: false, reason: "Refund journal is missing refund postings", exists: true };
  return { valid: true, exists: true };
}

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

export type HistoricalExceptionResolution = {
  id: string;
  exceptionKey: string;
  eligible: boolean;
  reason: string;
  evidence: HistoricalEvidence;
};

export type HistoricalEvidence = {
  databaseIdentity: string;
  event: {
    id: string;
    sourceEventKey: string | null;
    eventType: string | null;
    bookingId: string | null;
    paymentId: string | null;
    status: string | null;
  };
  journal: {
    id: string;
    sourceEventKey: string;
    eventType: string;
    bookingId: string | null;
    paymentId: string | null;
    currency: string;
    postings: Array<{ id: string; account: string; amountPaise: string; currency: string }>;
  } | null;
  exception: {
    id: string;
    exceptionKey: string;
    category: string;
    entityType: string;
    entityId: string;
    status: string;
  } | null;
};

export type HistoricalRecoveryResult = {
  rows: HistoricalExceptionResolution[];
  fingerprint: string;
  resolvedCount: number;
};

export type HistoricalTestPayoutEvidence = UnknownPayoutEvidence & {
  source: "TEST_API" | "DASHBOARD_OPERATOR";
  providerNamespace: "RAZORPAYX_TEST";
  fieldProvenance?: Record<string, "TEST_API" | "PROCESSED_WEBHOOK" | null>;
};

export type HistoricalTestPayoutRecoveryResult = {
  eligible: boolean;
  reason: string;
  fingerprint: string;
  resolvedCount: number;
  evidence: Record<string, unknown>;
};

export function historicalRecoveryFingerprint(report: HistoricalExceptionResolution[]): string {
  return createHash("sha256")
    .update(JSON.stringify(report.map((item) => item.evidence).sort((a, b) => a.event.id.localeCompare(b.event.id))))
    .digest("hex");
}

export function historicalExceptionIdentityReason(
  exception: HistoricalEvidence["exception"],
  eventId: string,
): string | null {
  if (!exception) return "Matching retry exception is missing";
  if (exception.exceptionKey !== `exhausted-event:${eventId}` ||
      exception.category !== "FINANCIAL_EVENT_RETRIES_EXHAUSTED" ||
      exception.entityType !== "financial_event" || exception.entityId !== eventId ||
      exception.status !== "OPEN")
    return "Retry exception identity, category, entity or status is invalid";
  return null;
}

function idsForPhase(phase: RecoveryPhase): readonly string[] {
  return phase === "captures"
    ? RECOVERY_CAPTURE_EVENT_IDS
    : [RECOVERY_CANCELLATION_EVENT_ID];
}

function isCancellationAccountingEnabled(config: RecoveryConfig): boolean {
  return config.cancellationAccountingEnabled === "true";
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

  if (phase === "cancellation" && !isCancellationAccountingEnabled(config)) {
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
            "Cancellation accounting must be explicitly enabled; statutory GST and subsidy reversals remain independently gated",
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
  if (plan.rows.some((item) => item.action === "BLOCKED"))
    throw new Error("Recovery plan contains BLOCKED events; no mutations were authorized");
  if (plan.rows.some((item) => !["REQUEUE", "MARK_PROCESSED", "NOOP"].includes(item.action)))
    throw new Error("Recovery plan contains an unknown action; refusing mutation");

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
      const verification = await verifyFinancialJournal(tx, {
        id: current.id,
        source_event_key: current.source_event_key,
        event_type: current.event_type,
        booking_id: current.booking_id,
        payment_id: current.payment_id,
      });
      if (current.journal_exists && !verification.valid)
        throw new Error(`Existing journal for ${item.id} failed verification: ${verification.reason}`);
      if (current.journal_exists) {
        await tx.$executeRaw(Prisma.sql`
          UPDATE financial_events SET status = 'PROCESSED', processed_at = COALESCE(processed_at, now()),
            lease_expires_at = NULL, claim_token = NULL, last_error = NULL
          WHERE id = ${item.id}::uuid
        `);
        continue;
      }
      if (current.status !== "FAILED" || current.attempt_count < 10 || current.last_error !==
          (phase === "captures" ? EXPECTED_CAPTURE_ERROR : EXPECTED_CANCELLATION_ERROR))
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

/** Resolves only the four allowlisted stale retry exceptions; it never changes events or journals. */
export async function resolveHistoricalStaleExceptions(
  prisma: PrismaClient,
  apply: boolean,
  expectedFingerprint?: string,
  databaseIdentity = "unknown",
): Promise<HistoricalRecoveryResult> {
  const inspect = async (executor: QueryExecutor): Promise<HistoricalExceptionResolution[]> => {
    const rows = await executor.$queryRaw<Array<{
      id: string;
      source_event_key: string;
      event_type: string;
      booking_id: string | null;
      payment_id: string | null;
      status: string;
      journal_id: string | null;
      journal_source_event_key: string | null;
      journal_event_type: string | null;
      journal_booking_id: string | null;
      journal_payment_id: string | null;
      journal_currency: string | null;
      posting_id: string | null;
      posting_account: string | null;
      posting_amount_paise: bigint | null;
      posting_currency: string | null;
      exception_id: string | null;
      exception_key: string | null;
      exception_category: string | null;
      exception_entity_type: string | null;
      exception_entity_id: string | null;
      exception_status: string | null;
    }>>(Prisma.sql`
      SELECT e.id::text, e.source_event_key, e.event_type, e.booking_id::text,
        e.payment_id::text, e.status,
        j.id::text journal_id, j.source_event_key journal_source_event_key,
        j.event_type journal_event_type, j.booking_id::text journal_booking_id,
        j.payment_id::text journal_payment_id, j.currency journal_currency,
        p.id::text posting_id, p.account posting_account,
        p.amount_paise posting_amount_paise, p.currency posting_currency,
        x.id::text exception_id, x.exception_key, x.category exception_category,
        x.entity_type exception_entity_type, x.entity_id exception_entity_id,
        x.status exception_status
      FROM financial_events e
      LEFT JOIN financial_journal_entries j
        ON j.source_event_key = e.source_event_key
      LEFT JOIN financial_postings p ON p.journal_entry_id = j.id
      LEFT JOIN financial_exceptions x
        ON x.exception_key = 'exhausted-event:' || e.id::text
      WHERE e.id IN (${sqlIds(RECOVERY_CAPTURE_EVENT_IDS)})
      ORDER BY e.id, j.id, p.id
    `);
    const report: HistoricalExceptionResolution[] = [];
    for (const id of RECOVERY_CAPTURE_EVENT_IDS) {
      const eventRows = rows.filter((row) => row.id === id);
      const first = eventRows[0];
      if (!first) {
        report.push({
          id,
          exceptionKey: `exhausted-event:${id}`,
          eligible: false,
          reason: `Event is not present in database target ${databaseIdentity}`,
          evidence: {
            databaseIdentity,
            event: { id, sourceEventKey: null, eventType: null, bookingId: null, paymentId: null, status: null },
            journal: null,
            exception: null,
          },
        });
        continue;
      }
      const journalRows = eventRows.filter((row) => row.journal_id !== null);
      const journal = journalRows.length > 0 ? {
        id: journalRows[0].journal_id!,
        sourceEventKey: journalRows[0].journal_source_event_key!,
        eventType: journalRows[0].journal_event_type!,
        bookingId: journalRows[0].journal_booking_id,
        paymentId: journalRows[0].journal_payment_id,
        currency: journalRows[0].journal_currency!,
        postings: journalRows.filter((row) => row.posting_id !== null).map((row) => ({
          id: row.posting_id!, account: row.posting_account!,
          amountPaise: row.posting_amount_paise!.toString(), currency: row.posting_currency!,
        })),
      } : null;
      const exception = first.exception_id ? {
        id: first.exception_id, exceptionKey: first.exception_key!, category: first.exception_category!,
        entityType: first.exception_entity_type!, entityId: first.exception_entity_id!, status: first.exception_status!,
      } : null;
      const event = {
        id, sourceEventKey: first.source_event_key, eventType: first.event_type,
        bookingId: first.booking_id, paymentId: first.payment_id, status: first.status,
      };
      const verification = first.status === "PROCESSED" && first.event_type === "PAYMENT_CAPTURED"
        ? await verifyFinancialJournal(executor, first)
        : { valid: false, reason: `Event is ${first.status}/${first.event_type}, expected PROCESSED/PAYMENT_CAPTURED` };
      const exceptionReason = historicalExceptionIdentityReason(exception, id);
      const exceptionValid = exceptionReason === null;
      const eligible = verification.valid && exceptionValid;
      report.push({
        id, exceptionKey: `exhausted-event:${id}`, eligible,
        reason: !verification.valid ? verification.reason ?? "Journal verification failed"
          : exceptionReason !== null ? exceptionReason
          : "Processed event has verified journal, postings and matching OPEN retry exception",
        evidence: { databaseIdentity, event, journal, exception },
      });
    }
    return report;
  };
  if (!apply) {
    const rows = await prisma.$transaction(async (tx) => {
      // Prisma emits BEGIN ISOLATION LEVEL REPEATABLE READ before this callback.
      // Read-only must be the first statement issued by the application callback.
      await tx.$executeRaw(Prisma.sql`SET TRANSACTION READ ONLY`);
      return inspect(tx);
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
    return { rows, fingerprint: historicalRecoveryFingerprint(rows), resolvedCount: 0 };
  }
  if (!expectedFingerprint) throw new Error("Reviewed recovery fingerprint is required for apply");
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw(Prisma.sql`SELECT id FROM financial_events
      WHERE id IN (${sqlIds(RECOVERY_CAPTURE_EVENT_IDS)}) ORDER BY id FOR UPDATE`);
    const exceptionKeys = RECOVERY_CAPTURE_EVENT_IDS.map((id) =>
      Prisma.sql`${`exhausted-event:${id}`}`,
    );
    await tx.$queryRaw(Prisma.sql`SELECT id FROM financial_exceptions
      WHERE exception_key IN (${Prisma.join(exceptionKeys)})
      ORDER BY exception_key FOR UPDATE`);
    const rows = await inspect(tx);
    const fingerprint = historicalRecoveryFingerprint(rows);
    if (fingerprint !== expectedFingerprint)
      throw new Error("Reviewed recovery fingerprint is missing or does not match current evidence inside the apply transaction");
    let resolvedCount = 0;
    for (const item of rows) {
      if (!item.eligible) throw new Error(`Historical exception ${item.id} is no longer eligible: ${item.reason}`);
      const resolved = await tx.$executeRaw`UPDATE financial_exceptions
        SET status = 'RESOLVED', resolved_at = COALESCE(resolved_at, now()),
            details = details || jsonb_build_object('resolvedBy', 'historical-recovery-cli',
              'resolvedAt', now())
        WHERE id = ${item.evidence.exception!.id}::uuid
          AND exception_key = ${item.exceptionKey}
          AND category = 'FINANCIAL_EVENT_RETRIES_EXHAUSTED'
          AND entity_type = 'financial_event' AND entity_id = ${item.id} AND status = 'OPEN'`;
      if (resolved !== 1) throw new Error(`Historical exception ${item.exceptionKey} changed during resolution`);
      resolvedCount += resolved;
      await tx.$executeRaw`INSERT INTO audit_events
        (id, action, entity_type, entity_id, after_json)
        VALUES (${randomUUID()}::uuid, 'FINANCIAL_STALE_EXCEPTION_RESOLVED',
          'financial_exception', ${item.exceptionKey},
          ${JSON.stringify({ exceptionKey: item.exceptionKey, planFingerprint: expectedFingerprint,
            resolvedBy: 'historical-recovery-cli' })}::jsonb)`;
    }
    return { rows, fingerprint, resolvedCount };
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
}

/** Explicit approval resume; ordinary worker polling intentionally ignores blocked events. */
export async function resumeApprovalBlockedCancellation(
  prisma: PrismaClient,
  eventId: string,
  config: RecoveryConfig,
  apply: boolean,
): Promise<{ eventId: string; eligible: boolean; reason: string }> {
  const row = (await prisma.$queryRaw<Array<{
    id: string; event_type: string; status: string; attempt_count: number; last_error: string | null;
  }>>(Prisma.sql`SELECT id::text, event_type, status, attempt_count, last_error
    FROM financial_events WHERE id = ${eventId}::uuid`))[0];
  if (!row) throw new Error(`Approval-blocked event not found: ${eventId}`);
  const eligible = row.event_type === "CANCELLATION_ADJUSTMENT" &&
    (row.last_error?.startsWith("APPROVAL_BLOCKED:") === true ||
      (row.last_error === LEGACY_APPROVAL_BLOCKED_CANCELLATION_ERROR && row.attempt_count >= 10)) &&
    isCancellationAccountingEnabled(config);
  const reason = eligible ? "Cancellation accounting approval is enabled; event may resume"
    : "Event is not approval-blocked or cancellation accounting approval is not enabled";
  if (!apply || !eligible) return { eventId, eligible, reason };
  await prisma.$transaction(async (tx) => {
    const moved = await tx.$executeRaw`UPDATE financial_events
      SET status = 'PENDING', attempt_count = 0, next_attempt_at = now(),
          lease_expires_at = NULL, claim_token = NULL, last_error = NULL
      WHERE id = ${eventId}::uuid AND event_type = 'CANCELLATION_ADJUSTMENT'
        AND (last_error LIKE 'APPROVAL_BLOCKED:%' OR
          (last_error = ${LEGACY_APPROVAL_BLOCKED_CANCELLATION_ERROR} AND attempt_count >= 10))
        AND status IN ('PENDING','FAILED')`;
    if (moved !== 1) throw new Error(`Approval-blocked event ${eventId} changed during resume`);
    await tx.$executeRaw`UPDATE financial_exceptions
      SET details = details || jsonb_build_object('resumedBy', 'approval-recovery-cli',
        'resumedAt', now())
      WHERE entity_type = 'booking' AND category LIKE 'CANCELLATION%PENDING_APPROVAL'
        AND entity_id = (SELECT booking_id::text FROM financial_events WHERE id = ${eventId}::uuid)`;
  });
  return { eventId, eligible: true, reason: "Approval-blocked cancellation queued for explicit processing" };
}

/** Resolves only the verified RazorpayX TEST unknown payout; it never creates a payout or ledger record. */
export async function resolveHistoricalTestUnknownPayout(
  prisma: PrismaClient,
  apply: boolean,
  expectedFingerprint: string | undefined,
  databaseIdentity: string,
  providerEvidence: HistoricalTestPayoutEvidence,
  operatorAuthorization: string,
): Promise<HistoricalTestPayoutRecoveryResult> {
  const inspect = async (executor: QueryExecutor): Promise<HistoricalTestPayoutRecoveryResult> => {
    const exceptionRows = await executor.$queryRaw<Array<{
      id: string; exception_key: string; category: string; entity_type: string; entity_id: string;
      status: string; created_timestamp: string; details: unknown;
    }>>(Prisma.sql`SELECT id::text, exception_key, category, entity_type, entity_id,
      status, to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS.US') created_timestamp, details FROM financial_exceptions
      WHERE id = ${HISTORICAL_TEST_PAYOUT_EXCEPTION_ID}::uuid`);
    const exception = exceptionRows[0];
    const webhooks = await executor.$queryRaw<Array<{
      id: string; event_id: string; payload_hash: string; status: string; error: string | null;
      payout_id: string | null; payout_status: string | null; payout_mode: string | null;
      payout_created_at: string | null; payout_reference_id: string | null;
      payout_notes_booking_id: string | null; payout_utr: string | null;
    }>>(Prisma.sql`SELECT id::text, event_id, payload_hash, status, error,
      payload #>> '{payload,payout,entity,id}' payout_id,
      payload #>> '{payload,payout,entity,status}' payout_status,
      payload #>> '{payload,payout,entity,mode}' payout_mode,
      payload #>> '{payload,payout,entity,created_at}' payout_created_at,
      payload #>> '{payload,payout,entity,reference_id}' payout_reference_id,
      payload #>> '{payload,payout,entity,notes,booking_id}' payout_notes_booking_id,
      payload #>> '{payload,payout,entity,utr}' payout_utr
      FROM payment_webhook_events
      WHERE provider = 'razorpayx:TEST'
        AND payload #>> '{payload,payout,entity,id}' = ${HISTORICAL_TEST_PAYOUT_ID}
      ORDER BY id`);
    const associations = await executor.$queryRaw<Array<{ payout_attempts: bigint; journal_entries: bigint }>>`SELECT
      (SELECT count(*) FROM payout_attempts WHERE provider_reference = ${HISTORICAL_TEST_PAYOUT_ID}
        OR bank_utr = ${HISTORICAL_TEST_PAYOUT_ID}
        OR provider_payload::text LIKE ${`%${HISTORICAL_TEST_PAYOUT_ID}%`}) payout_attempts,
      (SELECT count(*) FROM financial_journal_entries
        WHERE source_event_key LIKE ${`%${HISTORICAL_TEST_PAYOUT_ID}%`}) journal_entries`;
    const details = exception?.details as Record<string, unknown> | null;
    const diagnostics: string[] = [];
    if (!exception) diagnostics.push("exception is missing");
    else {
      if (exception.id !== HISTORICAL_TEST_PAYOUT_EXCEPTION_ID) diagnostics.push("exception.id mismatch");
      if (exception.exception_key !== HISTORICAL_TEST_PAYOUT_EXCEPTION_KEY) diagnostics.push("exception.key mismatch");
      if (exception.category !== "UNKNOWN_PROVIDER_PAYOUT") diagnostics.push("exception.category mismatch");
      if (exception.entity_type !== "provider_payout") diagnostics.push("exception.entity_type mismatch");
      if (exception.entity_id !== HISTORICAL_TEST_PAYOUT_ID) diagnostics.push("exception.entity_id mismatch");
      if (exception.status !== "OPEN") diagnostics.push(`exception.status is ${exception.status}, expected OPEN`);
      if (exception.created_timestamp !== "2026-12-20 06:29:06.541492") diagnostics.push("exception.created_at does not match 2026-12-20 06:29:06.541492 UTC");
      if (Number(details?.amount) !== 200000) diagnostics.push("exception.details.amount is not 200000 paise");
      if (details?.currency !== "INR") diagnostics.push("exception.details.currency is not INR");
    }
    const stored = webhooks.find((webhook) => webhook.payout_id === HISTORICAL_TEST_PAYOUT_ID);
    const mergeField = <T>(name: string, apiValue: T | null | undefined, storedValue: T | null | undefined) => {
      if (apiValue != null && storedValue != null && apiValue !== storedValue)
        diagnostics.push(`provider.${name} conflicts between TEST API and processed webhook evidence`);
      return { value: apiValue ?? storedValue ?? null, provenance: apiValue != null ? "TEST_API" : storedValue != null ? "PROCESSED_WEBHOOK" : null };
    };
    const createdAt = mergeField("created_at", providerEvidence.createdAt,
      stored?.payout_created_at ? Number(stored.payout_created_at) : null);
    const mode = mergeField("mode", providerEvidence.mode, stored?.payout_mode);
    const referenceId = mergeField("reference_id", providerEvidence.referenceId, stored?.payout_reference_id);
    const notesBookingId = mergeField("notes.booking_id", providerEvidence.notesBookingId, stored?.payout_notes_booking_id);
    const utr = mergeField("utr", providerEvidence.utr, stored?.payout_utr);
    if (providerEvidence.providerNamespace !== "RAZORPAYX_TEST") diagnostics.push("provider namespace is not RAZORPAYX_TEST");
    if (providerEvidence.id !== HISTORICAL_TEST_PAYOUT_ID) diagnostics.push("provider.id mismatch");
    if (providerEvidence.status.toLowerCase() !== "processed") diagnostics.push("provider.status is not processed");
    if (providerEvidence.amount !== 200000) diagnostics.push("provider.amount is not 200000 paise");
    if (providerEvidence.currency !== "INR") diagnostics.push("provider.currency is not INR");
    if (createdAt.value !== 1779263882) diagnostics.push("provider.created_at is missing or not 1779263882");
    if (mode.value?.toUpperCase() !== "IMPS") diagnostics.push("provider.mode is missing or not IMPS");
    if (referenceId.value !== "booking_1779263882132") diagnostics.push("provider.reference_id is missing or incorrect");
    if (notesBookingId.value !== "BOOKING_101") diagnostics.push("provider.notes.booking_id is missing or incorrect");
    if (!operatorAuthorization) diagnostics.push("operator authorization is missing");
    const webhookValid = webhooks.length === 2 && webhooks.every((webhook) =>
      webhook.payout_id === HISTORICAL_TEST_PAYOUT_ID && webhook.status === "PROCESSED" && webhook.error === null);
    const noAssociations = (associations[0]?.payout_attempts ?? 0n) === 0n &&
      (associations[0]?.journal_entries ?? 0n) === 0n;
    const evidence = {
      databaseIdentity,
      exception: exception ? {
        id: exception.id, key: exception.exception_key, category: exception.category,
        entityType: exception.entity_type, entityId: exception.entity_id,
        status: exception.status, createdAt: exception.created_timestamp, details,
      } : null,
      webhooks: webhooks.map((webhook) => ({ ...webhook })),
      associations: {
        payoutAttempts: (associations[0]?.payout_attempts ?? 0n).toString(),
        journalEntries: (associations[0]?.journal_entries ?? 0n).toString(),
      },
      providerEvidence: {
        ...providerEvidence, mode: mode.value, createdAt: createdAt.value,
        referenceId: referenceId.value, notesBookingId: notesBookingId.value, utr: utr.value,
        fieldProvenance: { createdAt: createdAt.provenance, mode: mode.provenance,
          referenceId: referenceId.provenance, notesBookingId: notesBookingId.provenance, utr: utr.provenance },
      },
      providerEvidenceFingerprint: unknownPayoutEvidenceFingerprint({
        ...providerEvidence, mode: mode.value, createdAt: createdAt.value,
        referenceId: referenceId.value, notesBookingId: notesBookingId.value, utr: utr.value,
      }),
    };
    const fingerprint = createHash("sha256").update(JSON.stringify(evidence)).digest("hex");
    if (!(webhooks.length === 2 && webhooks.every((webhook) =>
      webhook.payout_id === HISTORICAL_TEST_PAYOUT_ID && webhook.status === "PROCESSED" && webhook.error === null)))
      diagnostics.push("webhooks are not exactly two PROCESSED matching records without errors");
    if (!noAssociations) diagnostics.push("internal payout or journal associations exist");
    const eligible = diagnostics.length === 0;
    return {
      eligible,
      reason: eligible ? "Verified TEST payout evidence is eligible for acknowledgement" : diagnostics.join("; "),
      fingerprint, resolvedCount: 0, evidence,
    };
  };
  if (!apply) {
    const result = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw(Prisma.sql`SET TRANSACTION READ ONLY`);
      return inspect(tx);
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
    return result;
  }
  if (!expectedFingerprint) throw new Error("Reviewed TEST payout fingerprint is required for apply");
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw(Prisma.sql`SELECT id FROM financial_exceptions
      WHERE id = ${HISTORICAL_TEST_PAYOUT_EXCEPTION_ID}::uuid FOR UPDATE`);
    await tx.$queryRaw(Prisma.sql`SELECT id FROM payment_webhook_events
      WHERE provider = 'razorpayx:TEST'
        AND payload #>> '{payload,payout,entity,id}' = ${HISTORICAL_TEST_PAYOUT_ID}
      ORDER BY id FOR UPDATE`);
    const result = await inspect(tx);
    if (!result.eligible || result.fingerprint !== expectedFingerprint)
      throw new Error(`TEST payout evidence changed or is ineligible: ${result.reason}`);
    const resolvedProviderEvidence = result.evidence.providerEvidence as Record<string, unknown>;
    const resolvedProviderEvidenceFingerprint = String(result.evidence.providerEvidenceFingerprint);
    const updated = await tx.$executeRaw`UPDATE financial_exceptions
      SET status = 'RESOLVED', resolved_at = COALESCE(resolved_at, now()),
        details = details || jsonb_build_object('historicalResolution', jsonb_build_object(
          'resolvedBy', 'historical-test-payout-recovery-cli',
          'operatorAuthorization', ${operatorAuthorization},
          'providerEvidence', ${JSON.stringify(resolvedProviderEvidence)}::jsonb,
          'providerEvidenceFingerprint', ${resolvedProviderEvidenceFingerprint},
          'evidenceFingerprint', ${expectedFingerprint}))
      WHERE id = ${HISTORICAL_TEST_PAYOUT_EXCEPTION_ID}::uuid
        AND exception_key = ${HISTORICAL_TEST_PAYOUT_EXCEPTION_KEY}
        AND category = 'UNKNOWN_PROVIDER_PAYOUT'
        AND entity_type = 'provider_payout' AND entity_id = ${HISTORICAL_TEST_PAYOUT_ID}
        AND status = 'OPEN'`;
    if (updated !== 1) throw new Error("TEST payout exception identity changed during resolution");
    await tx.$executeRaw`INSERT INTO audit_events
      (id, action, entity_type, entity_id, after_json)
      VALUES (${randomUUID()}::uuid, 'HISTORICAL_TEST_UNKNOWN_PAYOUT_RESOLVED',
        'financial_exception', ${HISTORICAL_TEST_PAYOUT_EXCEPTION_KEY},
        ${JSON.stringify({ exceptionKey: HISTORICAL_TEST_PAYOUT_EXCEPTION_KEY,
          payoutId: HISTORICAL_TEST_PAYOUT_ID, evidenceFingerprint: expectedFingerprint,
          operatorAuthorization })}::jsonb)`;
    return { ...result, resolvedCount: 1 };
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
}
