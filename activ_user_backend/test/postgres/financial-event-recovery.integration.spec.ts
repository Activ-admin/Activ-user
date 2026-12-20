import { Prisma, PrismaClient } from "@prisma/client";
import {
  RECOVERY_CAPTURE_EVENT_IDS,
  recoverFinancialEvents,
} from "../../src/financial-worker/financial-event-recovery";

const describePostgres = process.env.ACTIV_PG_TEST_MARKER ? describe : describe.skip;

describePostgres("financial event recovery on isolated PostgreSQL", () => {
  let prisma: PrismaClient;

  beforeAll(async () => {
    const url = new URL(process.env.ACTIV_PG_TEST_URL ?? "");
    if (url.hostname !== "127.0.0.1" || url.pathname !== "/activ_integration_test")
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
});
