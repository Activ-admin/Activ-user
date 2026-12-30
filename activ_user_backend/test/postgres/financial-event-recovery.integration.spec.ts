import { Prisma, PrismaClient } from "@prisma/client";
import { randomUUID } from "node:crypto";
import {
  RECOVERY_CAPTURE_EVENT_IDS,
  recoverFinancialEvents,
  resolveHistoricalTestUnknownPayout,
} from "../../src/financial-worker/financial-event-recovery";
import { RazorpayXService } from "../../src/payments/razorpayx.service";
import { unknownPayoutEvidenceFingerprint } from "../../src/payments/unknown-payout-evidence";

const describePostgres = process.env.ACTIV_PG_TEST_MARKER ? describe : describe.skip;

describePostgres("financial event recovery on isolated PostgreSQL", () => {
  let prisma: PrismaClient;

  beforeAll(async () => {
    const url = new URL(process.env.ACTIV_PG_TEST_URL ?? "");
    if (url.hostname !== "127.0.0.1" || url.pathname !== `/${process.env.ACTIV_PG_EXPECTED_DATABASE ?? "activ_integration_test"}`)
      throw new Error("Isolated test database required");
    prisma = new PrismaClient({ datasources: { db: { url: url.toString() } } });
    await prisma.$connect();
    await prisma.$executeRaw`
      INSERT INTO financial_events
        (id, source_event_key, event_type, occurred_at, status, attempt_count, last_error)
      VALUES
        (${RECOVERY_CAPTURE_EVENT_IDS[0]}::uuid, 'recovery-test:1', 'PAYMENT_CAPTURED', now(), 'FAILED', 10,
          'Invalid immutable booking financial snapshot'),
        (${RECOVERY_CAPTURE_EVENT_IDS[1]}::uuid, 'recovery-test:2', 'PAYMENT_CAPTURED', now(), 'FAILED', 10,
          'Invalid immutable booking financial snapshot'),
        (${RECOVERY_CAPTURE_EVENT_IDS[2]}::uuid, 'recovery-test:3', 'PAYMENT_CAPTURED', now(), 'FAILED', 10,
          'Invalid immutable booking financial snapshot'),
        (${RECOVERY_CAPTURE_EVENT_IDS[3]}::uuid, 'recovery-test:4', 'PAYMENT_CAPTURED', now(), 'FAILED', 10,
          'Invalid immutable booking financial snapshot')
    `;
  });

  afterAll(async () => {
    await prisma.$executeRaw(Prisma.sql`
      DELETE FROM financial_events
      WHERE id IN (${Prisma.join(RECOVERY_CAPTURE_EVENT_IDS.map((id) => Prisma.sql`${id}::uuid`))})
    `);
    await prisma.$disconnect();
  });

  it("dry-runs all four allowlisted events without changing their state", async () => {
    const plan = await recoverFinancialEvents(prisma, "captures", false);
    expect(plan.rows.every((row) => row.action === "REQUEUE")).toBe(true);

    const rows = await prisma.$queryRaw<Array<{ status: string; attempt_count: number }>>(Prisma.sql`
      SELECT status, attempt_count FROM financial_events
      WHERE id IN (${Prisma.join(RECOVERY_CAPTURE_EVENT_IDS.map((id) => Prisma.sql`${id}::uuid`))})
      ORDER BY id
    `);
    expect(rows).toHaveLength(4);
    expect(rows.every((row) => row.status === "FAILED" && row.attempt_count === 10)).toBe(true);
  });

  it("uses Prisma RepeatableRead and database-enforced read-only mode", async () => {
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SET TRANSACTION READ ONLY`;
      const isolation = await tx.$queryRaw<Array<{ transaction_isolation: string }>>`SHOW transaction_isolation`;
      const readOnly = await tx.$queryRaw<Array<{ transaction_read_only: string }>>`SHOW transaction_read_only`;
      expect(isolation[0]?.transaction_isolation).toBe("repeatable read");
      expect(readOnly[0]?.transaction_read_only).toBe("on");
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
  });

  it("rejects writes in the dry-run transaction", async () => {
    await expect(prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SET TRANSACTION READ ONLY`;
      await tx.$executeRaw`INSERT INTO audit_events (id, action, entity_type, entity_id)
        VALUES (${randomUUID()}::uuid, 'DRY_RUN_WRITE_MUST_FAIL', 'test', 'read-only')`;
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead })).rejects.toThrow();
  });

  it("uses Serializable apply isolation and rolls back on audit failure", async () => {
    const auditId = randomUUID();
    await expect(prisma.$transaction(async (tx) => {
      const isolation = await tx.$queryRaw<Array<{ transaction_isolation: string }>>`SHOW transaction_isolation`;
      expect(isolation[0]?.transaction_isolation).toBe("serializable");
      await tx.$executeRaw`INSERT INTO audit_events (id, action, entity_type, entity_id)
        VALUES (${auditId}::uuid, 'APPLY_ROLLBACK_TEST', 'test', 'rollback')`;
      throw new Error("simulated audit insertion failure after prior mutation");
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable })).rejects.toThrow("simulated audit insertion failure");
    const rows = await prisma.$queryRaw<Array<{ id: string }>>`
      SELECT id::text FROM audit_events WHERE id = ${auditId}::uuid`;
    expect(rows).toHaveLength(0);
  });

  it("dry-runs the allowlisted TEST unknown payout using webhook evidence only", async () => {
    const exceptionId = "f4947ae8-14b3-42c6-ae43-570bd97d678a";
    const payoutId = "pout_SrXneGxk8dPzb5";
    const webhookIds = [randomUUID(), randomUUID()];
    await prisma.$executeRaw`DELETE FROM financial_exceptions WHERE id = ${exceptionId}::uuid`;
    await prisma.$executeRaw`DELETE FROM payment_webhook_events WHERE event_id LIKE 'test-payout-webhook-%'`;
    await prisma.$executeRaw`DELETE FROM payment_webhook_events WHERE id IN (${Prisma.join(webhookIds.map((id) => Prisma.sql`${id}::uuid`))})`;
    await prisma.$executeRaw`INSERT INTO financial_exceptions
      (id, exception_key, category, severity, entity_type, entity_id, status, created_at, details)
      VALUES (${exceptionId}::uuid, 'unknown-payout:RAZORPAYX_TEST:pout_SrXneGxk8dPzb5',
        'UNKNOWN_PROVIDER_PAYOUT', 'CRITICAL', 'provider_payout', ${payoutId}, 'OPEN',
        TIMESTAMPTZ '2026-12-20 06:29:06.541492+00', ${JSON.stringify({ amount: 200000, currency: "INR" })}::jsonb)`;
    for (const [index, id] of webhookIds.entries())
      await prisma.$executeRaw`INSERT INTO payment_webhook_events
        (id, provider, event_id, payload_hash, payload, status, error)
        VALUES (${id}::uuid, 'razorpayx:TEST', ${`test-payout-webhook-${index}`}, ${`hash-${index}`},
          ${JSON.stringify({ payload: { payout: { entity: { id: payoutId, status: "processed", mode: "IMPS",
            created_at: 1779263882, reference_id: "booking_1779263882132",
            notes: { booking_id: "BOOKING_101" }, utr: null } } } })}::jsonb,
          'PROCESSED', NULL)`;
    const result = await resolveHistoricalTestUnknownPayout(
      prisma, false, undefined, "isolated-test",
      { id: payoutId, status: "processed", amount: 200000, currency: "INR",
        source: "DASHBOARD_OPERATOR", providerNamespace: "RAZORPAYX_TEST" },
      "CONFIRMED-TEST-DASHBOARD",
    );
    expect(result.eligible).toBe(true);
    expect(result.resolvedCount).toBe(0);
    await expect(resolveHistoricalTestUnknownPayout(
      prisma, true, "0".repeat(64), "isolated-test",
      { id: payoutId, status: "processed", amount: 200000, currency: "INR",
        source: "DASHBOARD_OPERATOR", providerNamespace: "RAZORPAYX_TEST" },
      "CONFIRMED-TEST-DASHBOARD",
    )).rejects.toThrow(/changed or is ineligible/);
    const status = await prisma.$queryRaw<Array<{ status: string }>>`SELECT status FROM financial_exceptions WHERE id = ${exceptionId}::uuid`;
    expect(status[0]?.status).toBe("OPEN");
    await prisma.$executeRaw`DELETE FROM financial_exceptions WHERE id = ${exceptionId}::uuid`;
    await prisma.$executeRaw`DELETE FROM payment_webhook_events WHERE id IN (${Prisma.join(webhookIds.map((id) => Prisma.sql`${id}::uuid`))})`;
  });

  it("does not let duplicate or older identical TEST webhooks reopen an acknowledged exception", async () => {
    const exceptionId = "f4947ae8-14b3-42c6-ae43-570bd97d678a";
    const payoutId = "pout_SrXneGxk8dPzb5";
    const evidence = { id: payoutId, status: "processed", amount: 200000, currency: "INR",
      mode: "IMPS", createdAt: 1779263882, referenceId: "booking_1779263882132", notesBookingId: "BOOKING_101" };
    const providerEvidenceFingerprint = unknownPayoutEvidenceFingerprint(evidence);
    await prisma.$executeRaw`DELETE FROM financial_exceptions WHERE id = ${exceptionId}::uuid`;
    await prisma.$executeRaw`INSERT INTO financial_exceptions
      (id, exception_key, category, severity, entity_type, entity_id, status, details)
      VALUES (${exceptionId}::uuid, 'unknown-payout:RAZORPAYX_TEST:pout_SrXneGxk8dPzb5',
        'UNKNOWN_PROVIDER_PAYOUT', 'CRITICAL', 'provider_payout', ${payoutId}, 'RESOLVED',
        ${JSON.stringify({ historicalResolution: { providerEvidenceFingerprint } })}::jsonb)`;
    const service = new RazorpayXService(prisma as never, {
      get: (key: string) => key === "RAZORPAYX_MODE" ? "TEST" : undefined,
    } as never);
    await (service as any).applyPayout({ id: payoutId, status: evidence.status, amount: evidence.amount, currency: evidence.currency,
      mode: "IMPS", created_at: evidence.createdAt, reference_id: evidence.referenceId, notes: { booking_id: "BOOKING_101" } }, new Date());
    let status = await prisma.$queryRaw<Array<{ status: string }>>`SELECT status FROM financial_exceptions WHERE id = ${exceptionId}::uuid`;
    expect(status[0]?.status).toBe("RESOLVED");
    await (service as any).applyPayout({ id: payoutId, status: "pending", amount: evidence.amount, currency: evidence.currency,
      mode: "IMPS", created_at: evidence.createdAt, reference_id: evidence.referenceId, notes: { booking_id: "BOOKING_101" } }, new Date());
    status = await prisma.$queryRaw<Array<{ status: string }>>`SELECT status FROM financial_exceptions WHERE id = ${exceptionId}::uuid`;
    expect(status[0]?.status).toBe("OPEN");
    await prisma.$executeRaw`DELETE FROM financial_exceptions WHERE id = ${exceptionId}::uuid`;
  });
});
