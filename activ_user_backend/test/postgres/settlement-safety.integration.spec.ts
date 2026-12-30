import { Prisma } from "@prisma/client";
import { randomUUID } from "node:crypto";
import { PrismaService } from "../../src/database/prisma.service";
import { FinancialWorkerService } from "../../src/financial-worker/financial-worker.service";

const describePostgres = process.env.ACTIV_PG_TEST_MARKER
  ? describe
  : describe.skip;

describePostgres("settlement and refund safety on PostgreSQL", () => {
  let prisma: PrismaService;
  let service: FinancialWorkerService;
  let partnerId: string;
  let venueId: string;
  let bankId: string;
  let userId: string;
  let slotId: string;
  const payoutProvider = {
    executePayouts: jest.fn(),
    reconcilePayouts: jest.fn(),
  };

  const config = (values: Record<string, string> = {}) => ({
    get: jest.fn(
      (key: string) =>
        ({
          SETTLEMENT_PROVIDER: "DISABLED",
          SETTLEMENT_WORKING_DAYS: "0",
          PAYOUT_AUTOMATION_ENABLED: "false",
          PAYOUT_KILL_SWITCH: "true",
          RAZORPAYX_MODE: "TEST",
          PAYOUT_FAKE_PROVIDER_ENABLED: "false",
          REFUND_ENTITLEMENT_POLICY: "MANUAL_REVIEW",
          SETTLEMENT_LATE_ARRIVAL_NEXT_CYCLE: "true",
          ...values,
        })[key],
    ),
  });

  beforeAll(async () => {
    const url = new URL(process.env.ACTIV_PG_TEST_URL ?? "");
    if (
      url.hostname !== "127.0.0.1" ||
      url.pathname !== `/${process.env.ACTIV_PG_EXPECTED_DATABASE ?? "activ_integration_test"}` ||
      url.username !== "activ_integration" ||
      !process.env.ACTIV_PG_TEST_MARKER
    )
      throw new Error("Isolated test database required");

    prisma = new PrismaService({
      datasources: { db: { url: url.toString() } },
    });
    await prisma.$connect();
    const guard = await prisma.$queryRaw<Array<{ marker: string }>>`
      SELECT marker FROM activ_integration_guard`;
    expect(guard[0]?.marker).toBe(process.env.ACTIV_PG_TEST_MARKER);

    service = new FinancialWorkerService(
      prisma,
      {} as never,
      config() as never,
      payoutProvider as never,
    );
    partnerId = randomUUID();
    venueId = randomUUID();
    bankId = randomUUID();
    userId = randomUUID();
    const activityId = randomUUID();
    const facilityId = randomUUID();
    slotId = randomUUID();
    await prisma.$executeRawUnsafe(
      `INSERT INTO users (id, phone_e164, updated_at)
       VALUES ($1::uuid, $2, now())`,
      userId,
      `+919${Date.now().toString().slice(-9)}`,
    );
    await prisma.$executeRawUnsafe(
      `INSERT INTO partners (id, legal_name, status, updated_at)
       VALUES ($1::uuid, 'Settlement Test Partner', 'ACTIVE', now())`,
      partnerId,
    );
    await prisma.$executeRawUnsafe(
      `INSERT INTO partner_business_profiles
       (id, partner_id, business_name, kyc_status, updated_at)
       VALUES ($1::uuid, $2::uuid, 'Settlement Test Partner', 'APPROVED', now())`,
      randomUUID(),
      partnerId,
    );
    await prisma.$executeRawUnsafe(
      `INSERT INTO venues
       (id, partner_id, name, city_code, latitude, longitude, status,
        policy_version, financial_cutoff_minutes)
       VALUES ($1::uuid, $2::uuid, 'Settlement Test Venue', 'test-city', 1, 1,
        'PUBLISHED', 'test', 0)`,
      venueId,
      partnerId,
    );
    await prisma.$executeRawUnsafe(
      `INSERT INTO activities (id, sport_code, name, status)
       VALUES ($1::uuid, $2, $3, 'PUBLISHED')`,
      activityId,
      `test-${activityId}`,
      `Test ${activityId}`,
    );
    await prisma.$executeRawUnsafe(
      `INSERT INTO facilities (id, venue_id, activity_id, name, capacity)
       VALUES ($1::uuid, $2::uuid, $3::uuid, 'Test Court', 10)`,
      facilityId,
      venueId,
      activityId,
    );
    await prisma.$executeRawUnsafe(
      `INSERT INTO slots
       (id, facility_id, starts_at, ends_at, capacity, price_paise)
       VALUES ($1::uuid, $2::uuid, now() - interval '10 days',
        now() - interval '10 days' + interval '1 hour', 10, 100000)`,
      slotId,
      facilityId,
    );
    await prisma.$executeRawUnsafe(
      `INSERT INTO partner_bank_accounts
       (id, partner_id, account_holder_name, bank_name, account_number,
        account_number_last4, ifsc_code, status, is_primary, reviewed_at,
        beneficiary_approved_at, updated_at)
       VALUES ($1::uuid, $2::uuid, 'Test Holder', 'Test Bank', '0000000001',
        '0001', 'TEST0000001', 'APPROVED', true, now(), now(), now())`,
      bankId,
      partnerId,
    );
  });

  afterAll(async () => prisma?.$disconnect());

  async function createCapture(
    entitlementPaise: number,
    commissionPaise: number,
    owner: { partnerId?: string; venueId?: string } = {},
  ) {
    const bookingId = randomUUID();
    const paymentId = randomUUID();
    const journalId = randomUUID();
    const total = entitlementPaise + commissionPaise;
    const snapshot = {
      schemaVersion: 2,
      total,
      tax: 0,
      financial: {
        slotAmountPaise: total,
        netSlotAmountPaise: total,
        partnerNetBasePaise: total,
        discountFunding: "NONE",
        platformFundedDiscountPaise: 0,
        partnerFundedDiscountPaise: 0,
        partnerCommission: {
          policyId: randomUUID(),
          version: 1,
          scope: "GLOBAL",
          rateBps: Math.round((commissionPaise * 10_000) / total),
          baseAmountPaise: total,
          amountPaise: commissionPaise,
        },
        customerPlatformFee: {
          policyId: randomUUID(),
          version: 1,
          scope: "GLOBAL",
          rateBps: 0,
          baseAmountPaise: total,
          amountPaise: 0,
        },
      },
    };
    await prisma.$executeRawUnsafe(
      `INSERT INTO bookings
       (id, booking_reference, public_code, user_id, slot_id, status,
        policy_version, subtotal_paise, total_paise, financial_snapshot,
        starts_at, updated_at)
       VALUES ($1::uuid, $2, $3, $4::uuid, $5::uuid, 'CONFIRMED', 'test',
        $6, $6, $7::jsonb, now() - interval '10 days', now())`,
      bookingId,
      `ACT-TEST-${bookingId}`,
      `LEGACY-${bookingId}`,
      userId,
      slotId,
      total,
      JSON.stringify(snapshot),
    );
    await prisma.$executeRawUnsafe(
      `INSERT INTO payments
       (id, booking_id, provider, provider_order_id, provider_payment_id,
        status, amount_paise, captured_at, gateway_settled_at, updated_at)
       VALUES ($1::uuid, $2::uuid, 'razorpay', $3, $4, 'CAPTURED', $5,
        now() - interval '10 days', now() - interval '9 days', now())`,
      paymentId,
      bookingId,
      `order_${paymentId}`,
      `pay_${paymentId}`,
      total,
    );
    await prisma.$executeRawUnsafe(
      `INSERT INTO financial_journal_entries
       (id, source_event_key, event_type, booking_id, payment_id, venue_id,
        partner_id, currency, occurred_at, capture_at, discount_funding,
        tax_treatment, payout_eligible, policy_snapshot)
       VALUES ($1::uuid, $2, 'PAYMENT_CAPTURED', $3::uuid, $4::uuid, $5::uuid,
        $6::uuid, 'INR', now() - interval '10 days', now() - interval '10 days',
        'NONE', 'NOT_APPLICABLE', true, $7::jsonb)`,
      journalId,
      `payment-captured:${paymentId}`,
      bookingId,
      paymentId,
      owner.venueId ?? venueId,
      owner.partnerId ?? partnerId,
      JSON.stringify(snapshot),
    );
    await prisma.$executeRawUnsafe(
      `INSERT INTO financial_postings
       (id, journal_entry_id, account, amount_paise, currency) VALUES
       ($1::uuid, $2::uuid, 'PARTNER_GROSS', $3, 'INR'),
       ($4::uuid, $2::uuid, 'PARTNER_ENTITLEMENT', $5, 'INR'),
       ($6::uuid, $2::uuid, 'PARTNER_COMMISSION', $7, 'INR')`,
      randomUUID(),
      journalId,
      total,
      randomUUID(),
      -entitlementPaise,
      randomUUID(),
      -commissionPaise,
    );
    return { bookingId, paymentId, journalId, snapshot };
  }

  async function processRefund(
    bookingId: string,
    paymentId: string,
    amount: number,
  ) {
    const refundId = randomUUID();
    await prisma.$executeRawUnsafe(
      `INSERT INTO refunds
       (id, booking_id, payment_id, amount_paise, provider_ref, status, updated_at)
       VALUES ($1::uuid, $2::uuid, $3::uuid, $4, $5, 'PROCESSED', now())`,
      refundId,
      bookingId,
      paymentId,
      amount,
      `refund_${refundId}`,
    );
    return refundId;
  }

  it("reproduces the UUID/text failure and allocates multiple UUIDs after the fix", async () => {
    const first = await createCapture(800, 200);
    const second = await createCapture(1_200, 300);
    const snapshotBefore = await prisma.booking.findUniqueOrThrow({
      where: { id: first.bookingId },
      select: { financialSnapshot: true },
    });

    await expect(
      prisma.$queryRaw(Prisma.sql`
        SELECT id FROM financial_journal_entries
        WHERE id IN (${Prisma.join([first.journalId, second.journalId])})`),
    ).rejects.toThrow(/operator does not exist: uuid = text/i);

    const concurrent = new FinancialWorkerService(
      prisma,
      {} as never,
      config() as never,
      payoutProvider as never,
    ) as any;
    await Promise.all([
      (service as any).generateSettlementBatches(),
      concurrent.generateSettlementBatches(),
    ]);

    const batches = await prisma.$queryRaw<
      Array<{
        id: string;
        status: string;
        hold_reason: string;
        amount_paise: bigint;
        finalized_at: Date | null;
      }>
    >`SELECT id, status, hold_reason, amount_paise, finalized_at FROM settlement_batches
       WHERE id IN (
         SELECT batch_id FROM settlement_allocations
         WHERE journal_entry_id IN (${Prisma.join([
           Prisma.sql`${first.journalId}::uuid`,
           Prisma.sql`${second.journalId}::uuid`,
         ])})
       )`;
    expect(batches).toHaveLength(1);
    expect(batches[0]).toMatchObject({
      status: "HELD",
      hold_reason: "SETTLEMENT_PROVIDER_DISABLED",
      amount_paise: 2_000n,
    });
    expect(batches[0].finalized_at).not.toBeNull();
    const finalizedBatch = await prisma.settlementBatch.findUniqueOrThrow({
      where: { id: batches[0].id },
      select: { amountPaise: true, cycleDate: true, finalizedAt: true },
    });
    const late = await createCapture(700, 100);
    await (service as any).generateSettlementBatches();
    const lateBatch = await prisma.$queryRaw<Array<{ cycle_date: Date; amount_paise: bigint }>>`
      SELECT batch.cycle_date, batch.amount_paise
      FROM settlement_batches batch
      JOIN settlement_allocations allocation ON allocation.batch_id = batch.id
      WHERE allocation.journal_entry_id = ${late.journalId}::uuid`;
    expect(lateBatch).toHaveLength(1);
    expect(lateBatch[0].cycle_date.getTime()).toBeGreaterThan(finalizedBatch.cycleDate.getTime());
    expect(lateBatch[0].amount_paise).toBe(700n);
    const finalizedAfterLate = await prisma.settlementBatch.findUniqueOrThrow({
      where: { id: batches[0].id },
      select: { amountPaise: true, finalizedAt: true },
    });
    expect(finalizedAfterLate.amountPaise).toBe(finalizedBatch.amountPaise);
    expect(finalizedAfterLate.finalizedAt).toEqual(finalizedBatch.finalizedAt);
    const allocations = await prisma.$queryRaw<
      Array<{
        journal_entry_id: string;
        amount_paise: bigint;
      }>
    >`SELECT journal_entry_id, amount_paise FROM settlement_allocations
       WHERE journal_entry_id IN (${Prisma.join([
         Prisma.sql`${first.journalId}::uuid`,
         Prisma.sql`${second.journalId}::uuid`,
       ])}) ORDER BY amount_paise`;
    expect(allocations).toEqual([
      { journal_entry_id: first.journalId, amount_paise: 800n },
      { journal_entry_id: second.journalId, amount_paise: 1_200n },
    ]);

    await (service as any).generateSettlementBatches();
    expect(await prisma.settlementAllocation.count({ where: { journalEntryId: { in: [first.journalId, second.journalId] } } })).toBe(2);
    expect(await prisma.settlementBatch.count({ where: { partnerId } })).toBe(2);
    const payoutAttempts = await prisma.$queryRaw<Array<{ count: bigint }>>`
      SELECT count(*)::bigint count FROM payout_attempts attempt
      JOIN settlement_batches batch ON batch.id = attempt.batch_id
      WHERE batch.partner_id = ${partnerId}::uuid`;
    expect(payoutAttempts[0]?.count ?? 0n).toBe(0n);

    const commissions = await prisma.$queryRaw<Array<{ amount: bigint }>>`
      SELECT sum(p.amount_paise)::bigint amount
      FROM financial_postings p
      JOIN financial_journal_entries j ON j.id = p.journal_entry_id
      WHERE j.booking_id IN (${Prisma.join([
        Prisma.sql`${first.bookingId}::uuid`,
        Prisma.sql`${second.bookingId}::uuid`,
      ])}) AND p.account = 'PARTNER_COMMISSION'`;
    expect(commissions[0]?.amount).toBe(-500n);
    const snapshotAfter = await prisma.booking.findUniqueOrThrow({
      where: { id: first.bookingId },
      select: { financialSnapshot: true },
    });
    expect(snapshotAfter).toEqual(snapshotBefore);
  });

  it("posts an idempotent frozen cancellation adjustment for the original partner amounts", async () => {
    const capture = await createCapture(88_200, 10_000);
    const snapshot = {
      ...capture.snapshot,
      financial: {
        ...(capture.snapshot as any).financial,
        partnerEntitlementPaise: 88_200,
      },
    };
    await prisma.booking.update({
      where: { id: capture.bookingId },
      data: { financialSnapshot: snapshot },
    });
    await prisma.financialEvent.create({
      data: {
        id: randomUUID(),
        sourceEventKey: `cancellation-adjustment:${capture.bookingId}`,
        eventType: "CANCELLATION_ADJUSTMENT",
        bookingId: capture.bookingId,
        paymentId: capture.paymentId,
        occurredAt: new Date(),
      },
    });

    const accountingWorker = new FinancialWorkerService(
      prisma,
      {} as never,
      config({
        CANCELLATION_ACCOUNTING_ENABLED: "true",
        CANCELLATION_GST_REVERSAL_ENABLED: "true",
        CANCELLATION_PLATFORM_SUBSIDY_REVERSAL_ENABLED: "true",
      }) as never,
      payoutProvider as never,
    ) as any;
    await accountingWorker.postLedgerEvents();
    await accountingWorker.postLedgerEvents();

    const journals = await prisma.$queryRaw<
      Array<{ id: string; event_type: string }>
    >`
      SELECT id, event_type FROM financial_journal_entries
      WHERE source_event_key LIKE ${`cancellation-adjustment:${capture.bookingId}:%`}
    `;
    expect(journals).toEqual([
      expect.objectContaining({ event_type: "CANCELLATION_ADJUSTMENT" }),
    ]);
    const postings = await prisma.$queryRaw<
      Array<{ account: string; amount_paise: bigint }>
    >`
      SELECT account, amount_paise FROM financial_postings
      WHERE journal_entry_id = ${journals[0].id}::uuid
      ORDER BY account
    `;
    expect(postings).toEqual(
      expect.arrayContaining([
        { account: "PARTNER_ENTITLEMENT", amount_paise: 88_200n },
        { account: "PARTNER_GROSS", amount_paise: -88_200n },
        { account: "PARTNER_COMMISSION", amount_paise: 10_000n },
        { account: "PARTNER_GROSS", amount_paise: -10_000n },
      ]),
    );
    expect(postings.reduce((sum, item) => sum + item.amount_paise, 0n)).toBe(0n);
    expect(
      await prisma.financialJournalEntry.count({
        where: {
          sourceEventKey: { startsWith: `cancellation-adjustment:${capture.bookingId}:` },
        },
      }),
    ).toBe(1);
  });

  it("uses all three venue cutoffs, including pending gateway evidence, before finalizing one batch", async () => {
    const partner = randomUUID();
    const bank = randomUUID();
    await prisma.$executeRawUnsafe(
      `INSERT INTO partners (id, legal_name, status, updated_at)
       VALUES ($1::uuid, 'Three Venue Settlement Partner', 'ACTIVE', now())`,
      partner,
    );
    await prisma.$executeRawUnsafe(
      `INSERT INTO partner_business_profiles
       (id, partner_id, business_name, kyc_status, updated_at)
       VALUES ($1::uuid, $2::uuid, 'Three Venue Settlement Partner', 'APPROVED', now())`,
      randomUUID(),
      partner,
    );
    await prisma.$executeRawUnsafe(
      `INSERT INTO partner_bank_accounts
       (id, partner_id, account_holder_name, bank_name, account_number,
        account_number_last4, ifsc_code, status, is_primary, reviewed_at,
        beneficiary_approved_at, updated_at)
       VALUES ($1::uuid, $2::uuid, 'Three Venue Holder', 'Three Venue Bank',
        '0000000011', '0011', 'THREE000001', 'APPROVED', true, now(), now(), now())`,
      bank,
      partner,
    );
    const venues = [
      { id: randomUUID(), cutoff: 1200 },
      { id: randomUUID(), cutoff: 1260 },
      { id: randomUUID(), cutoff: 1380 },
    ];
    for (const [index, venue] of venues.entries())
      await prisma.$executeRawUnsafe(
        `INSERT INTO venues
         (id, partner_id, name, city_code, latitude, longitude, status,
          policy_version, financial_cutoff_minutes)
         VALUES ($1::uuid, $2::uuid, $3, $4, 1, 1, 'PUBLISHED', 'test', $5)`,
        venue.id,
        partner,
        `Three Venue ${index}`,
        `three-venue-${venue.id}`,
        venue.cutoff,
      );
    const captures = await Promise.all([
      createCapture(800, 200, { partnerId: partner, venueId: venues[0].id }),
      createCapture(900, 100, { partnerId: partner, venueId: venues[1].id }),
      createCapture(700, 100, { partnerId: partner, venueId: venues[2].id }),
    ]);
    await prisma.payment.update({
      where: { id: captures[2].paymentId },
      data: { gatewaySettledAt: null },
    });

    await (service as any).generateSettlementBatches();
    const batch = await prisma.$queryRaw<
      Array<{ id: string; finalized_at: Date | null; closing_evidence: unknown }>
    >`
      SELECT batch.id, batch.finalized_at, batch.closing_evidence
      FROM settlement_batches batch
      JOIN settlement_allocations allocation ON allocation.batch_id = batch.id
      WHERE allocation.journal_entry_id = ${captures[0].journalId}::uuid`;
    expect(batch).toHaveLength(1);
    expect(batch[0].finalized_at).not.toBeNull();
    const evidence = batch[0].closing_evidence as Array<{ venueId: string; cutoffMinutes: number }>;
    expect(evidence.map((item) => item.cutoffMinutes).sort((a, b) => a - b)).toEqual([1200, 1260, 1380]);
    expect(await prisma.settlementAllocation.count({
      where: { journalEntryId: captures[2].journalId },
    })).toBe(0);
    expect(await prisma.settlementAllocation.count({
      where: { journalEntryId: { in: captures.slice(0, 2).map((capture) => capture.journalId) } },
    })).toBe(2);
  });

  it("keeps finalized closing evidence immutable when the venue schedule changes", async () => {
    const before = await prisma.$queryRaw<
      Array<{ id: string; venue_id: string; finalized_at: Date | null; closing_evidence: unknown }>
    >`SELECT batch.id, batch.finalized_at, batch.closing_evidence
       , allocation.venue_id
       FROM settlement_batches batch
       JOIN settlement_allocations allocation ON allocation.batch_id = batch.id
       WHERE batch.finalized_at IS NOT NULL
       ORDER BY batch.created_at LIMIT 1`;
    expect(before).toHaveLength(1);
    expect(before[0].finalized_at).not.toBeNull();

    await prisma.$executeRawUnsafe(
      `UPDATE venues SET financial_cutoff_minutes = 1380 WHERE id = $1::uuid`,
      before[0].venue_id,
    );
    await (service as any).finalizeDueSettlementBatches();
    const after = await prisma.settlementBatch.findUniqueOrThrow({
      where: { id: before[0].id },
      select: { finalizedAt: true, closingEvidence: true },
    });
    expect(after.finalizedAt).toEqual(before[0].finalized_at);
    expect(after.closingEvidence).toEqual(before[0].closing_evidence);
    await prisma.$executeRawUnsafe(
      `UPDATE venues SET financial_cutoff_minutes = 0 WHERE id = $1::uuid`,
      before[0].venue_id,
    );
  });

  it("rolls a failed allocation transaction back completely", async () => {
    const capture = await createCapture(777, 1);
    const before = await prisma.settlementBatch.findFirstOrThrow();
    await prisma.$executeRawUnsafe(`CREATE FUNCTION activ_test_reject_allocation() RETURNS trigger
      LANGUAGE plpgsql AS $$ BEGIN
        IF NEW.amount_paise = 777 THEN RAISE EXCEPTION 'synthetic allocation failure'; END IF;
        RETURN NEW;
      END $$`);
    await prisma.$executeRawUnsafe(`CREATE TRIGGER activ_test_reject_allocation
      BEFORE INSERT ON settlement_allocations
      FOR EACH ROW EXECUTE FUNCTION activ_test_reject_allocation()`);
    await expect((service as any).generateSettlementBatches()).rejects.toThrow(
      /synthetic allocation failure/i,
    );
    await prisma.$executeRawUnsafe(
      `DROP TRIGGER activ_test_reject_allocation ON settlement_allocations`,
    );
    await prisma.$executeRawUnsafe(
      `DROP FUNCTION activ_test_reject_allocation()`,
    );
    expect(
      await prisma.settlementAllocation.count({
        where: { journalEntryId: capture.journalId },
      }),
    ).toBe(0);
    expect(
      await prisma.settlementBatch.findUnique({ where: { id: before.id } }),
    ).toMatchObject({
      amountPaise: before.amountPaise,
    });
  });

  it("rolls back a finalization crash and safely finalizes the same batch after restart", async () => {
    await prisma.$executeRawUnsafe(
      `UPDATE venues SET financial_cutoff_minutes = 1260 WHERE id = $1::uuid`,
      venueId,
    );
    const capture = await createCapture(778, 1);
    const batchId = randomUUID();
    const allocationId = randomUUID();
    await prisma.$executeRawUnsafe(
      `INSERT INTO settlement_batches
       (id, idempotency_key, partner_id, bank_account_id, bank_account_version,
        currency, cycle_date, provider, status, amount_paise, eligibility_at,
        hold_reason, finalization_cutoff_at)
       SELECT $1::uuid, $2, j.partner_id, $3::uuid, 1, j.currency,
        (j.capture_at + interval '330 minutes')::date, 'DISABLED', 'HELD',
        779, now() - interval '1 minute', 'SETTLEMENT_PROVIDER_DISABLED',
        now() - interval '1 minute'
       FROM financial_journal_entries j WHERE j.id = $4::uuid`,
      batchId,
      `settlement:finalization-crash:${batchId}`,
      bankId,
      capture.journalId,
    );
    await prisma.$executeRawUnsafe(
      `INSERT INTO settlement_allocations
       (id, batch_id, journal_entry_id, booking_id, venue_id, amount_paise)
       SELECT $1::uuid, $2::uuid, j.id, j.booking_id, j.venue_id, 779
       FROM financial_journal_entries j WHERE j.id = $3::uuid`,
      allocationId,
      batchId,
      capture.journalId,
    );
    await prisma.$executeRawUnsafe(`CREATE FUNCTION activ_test_reject_finalization() RETURNS trigger
      LANGUAGE plpgsql AS $$ BEGIN
        IF OLD.finalized_at IS NULL AND NEW.finalized_at IS NOT NULL THEN
          RAISE EXCEPTION 'synthetic finalization crash';
        END IF;
        RETURN NEW;
      END $$`);
    await prisma.$executeRawUnsafe(`CREATE TRIGGER activ_test_reject_finalization
      BEFORE UPDATE ON settlement_batches
      FOR EACH ROW EXECUTE FUNCTION activ_test_reject_finalization()`);
    try {
      await expect((service as any).finalizeDueSettlementBatches()).rejects.toThrow(
        /synthetic finalization crash/i,
      );
    } finally {
      await prisma.$executeRawUnsafe(
        `DROP TRIGGER IF EXISTS activ_test_reject_finalization ON settlement_batches`,
      );
      await prisma.$executeRawUnsafe(
        `DROP FUNCTION IF EXISTS activ_test_reject_finalization()`,
      );
      await prisma.$executeRawUnsafe(
        `UPDATE venues SET financial_cutoff_minutes = 0 WHERE id = $1::uuid`,
        venueId,
      );
    }

    const interrupted = await prisma.$queryRaw<
      Array<{ id: string; finalized_at: Date | null; amount_paise: bigint }>
    >`SELECT batch.id, batch.finalized_at, batch.amount_paise
       FROM settlement_batches batch
       JOIN settlement_allocations allocation ON allocation.batch_id = batch.id
       WHERE batch.id = ${batchId}::uuid`;
    expect(interrupted).toHaveLength(1);
    expect(interrupted[0]).toMatchObject({
      finalized_at: null,
      amount_paise: 779n,
    });

    // A fresh worker instance represents a restart. It must finalize the
    // durable pre-finalization batch exactly once.
    const restarted = new FinancialWorkerService(
      prisma,
      {} as never,
      config() as never,
      payoutProvider as never,
    ) as any;
    await restarted.finalizeDueSettlementBatches();
    const finalized = await prisma.$queryRaw<
      Array<{ finalized_at: Date | null; amount_paise: bigint }>
    >`SELECT batch.finalized_at, batch.amount_paise
       FROM settlement_batches batch
       JOIN settlement_allocations allocation ON allocation.batch_id = batch.id
       WHERE allocation.journal_entry_id = ${capture.journalId}::uuid`;
    expect(finalized[0].finalized_at).not.toBeNull();
    expect(finalized[0].amount_paise).toBe(779n);

    const finalizedAt = finalized[0].finalized_at;
    await restarted.finalizeDueSettlementBatches();
    const rerun = await prisma.settlementBatch.findFirstOrThrow({
      where: { id: batchId },
      select: { finalizedAt: true, amountPaise: true },
    });
    expect(rerun).toEqual({ finalizedAt, amountPaise: 779n });
    expect(
      await prisma.settlementAllocation.count({
        where: { journalEntryId: capture.journalId },
      }),
    ).toBe(1);
  });

  it("creates one durable pre-allocation refund exception and preserves every payout-phase guard", async () => {
    const beforeAllocation = await createCapture(500, 100);
    const refundBefore = await processRefund(
      beforeAllocation.bookingId,
      beforeAllocation.paymentId,
      600,
    );
    await (service as any).monitorRefunds();
    await (service as any).monitorRefunds();
    expect(
      await prisma.financialException.count({
        where: { exceptionKey: `refund-entitlement:${refundBefore}` },
      }),
    ).toBe(1);
    const entitlementException = await prisma.financialException.findUniqueOrThrow({
      where: { exceptionKey: `refund-entitlement:${refundBefore}` },
    });
    const resolvedAt = new Date("2026-12-16T12:00:00.000Z");
    await prisma.financialException.update({
      where: { id: entitlementException.id },
      data: { status: "RESOLVED", resolvedAt },
    });
    await (service as any).monitorRefunds();
    expect(
      await prisma.financialException.findUnique({
        where: { id: entitlementException.id },
      }),
    ).toMatchObject({ status: "RESOLVED", resolvedAt });
    await (service as any).generateSettlementBatches();
    expect(
      await prisma.settlementAllocation.count({
        where: { journalEntryId: beforeAllocation.journalId },
      }),
    ).toBe(0);

    const allocated = await prisma.settlementAllocation.findFirstOrThrow();
    const allocatedJournal =
      await prisma.financialJournalEntry.findUniqueOrThrow({
        where: { id: allocated.journalEntryId },
      });
    const refundAfter = await processRefund(
      allocatedJournal.bookingId!,
      allocatedJournal.paymentId!,
      100,
    );
    await prisma.settlementBatch.update({
      where: { id: allocated.batchId },
      data: { status: "READY", holdReason: null },
    });
    await (service as any).monitorRefunds();
    expect(
      await prisma.settlementBatch.findUnique({
        where: { id: allocated.batchId },
      }),
    ).toMatchObject({ status: "HELD", holdReason: "REFUND_AFTER_ALLOCATION" });

    await prisma.settlementBatch.update({
      where: { id: allocated.batchId },
      data: { status: "PROCESSING" },
    });
    await (service as any).monitorRefunds();
    expect(
      await prisma.financialException.findUnique({
        where: { exceptionKey: `refund-payout-phase:${refundAfter}` },
      }),
    ).toMatchObject({ category: "REFUND_DURING_PAYOUT", severity: "CRITICAL" });

    await prisma.settlementBatch.update({
      where: { id: allocated.batchId },
      data: { status: "COMPLETED" },
    });
    await (service as any).monitorRefunds();
    expect(
      await prisma.financialException.findUnique({
        where: { exceptionKey: `refund-payout-phase:${refundAfter}` },
      }),
    ).toMatchObject({ category: "REFUND_AFTER_PAYOUT", severity: "CRITICAL" });
  });

  it("enforces the payout kill switch without creating attempts or calling a provider", async () => {
    const blockedProvider = { executePayouts: jest.fn() };
    const blocked = new FinancialWorkerService(
      prisma,
      {} as never,
      config({
        SETTLEMENT_PROVIDER: "RAZORPAYX",
        PAYOUT_AUTOMATION_ENABLED: "true",
        PAYOUT_KILL_SWITCH: "true",
      }) as never,
      blockedProvider as never,
    ) as any;
    const attemptsBefore = await prisma.payoutAttempt.count();
    await blocked.executePayouts();
    expect(blockedProvider.executePayouts).not.toHaveBeenCalled();
    expect(await prisma.payoutAttempt.count()).toBe(attemptsBefore);
  });
});
