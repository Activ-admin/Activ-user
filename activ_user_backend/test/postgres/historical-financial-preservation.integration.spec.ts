import { randomUUID } from 'node:crypto';
import { FinancialPolicyScope, FinancialPolicyType } from '@prisma/client';
import { PrismaService } from '../../src/database/prisma.service';

const describePostgres = process.env.ACTIV_PG_TEST_MARKER ? describe : describe.skip;

describePostgres('historical financial preservation', () => {
  let prisma: PrismaService;

  beforeAll(async () => {
    const url = new URL(process.env.ACTIV_PG_TEST_URL ?? '');
    if (url.hostname !== '127.0.0.1' || url.pathname !== `/${process.env.ACTIV_PG_EXPECTED_DATABASE ?? "activ_integration_test"}` ||
        url.username !== 'activ_integration' || !process.env.ACTIV_PG_TEST_MARKER) {
      throw new Error('Isolated test database required');
    }
    prisma = new PrismaService({ datasources: { db: { url: url.toString() } } } as any);
    await prisma.$connect();
  });

  afterAll(async () => prisma?.$disconnect());

  it('keeps completed and held settlement records byte-equivalent after policy changes', async () => {
    const suffix = randomUUID();
    const partnerId = randomUUID();
    const venueId = randomUUID();
    const activityId = randomUUID();
    const facilityId = randomUUID();
    const actorId = randomUUID();
    const userId = randomUUID();
    const bankId = randomUUID();
    const slotA = randomUUID();
    const slotB = randomUUID();
    const bookingA = randomUUID();
    const bookingB = randomUUID();
    const paymentA = randomUUID();
    const paymentB = randomUUID();
    const journalA = randomUUID();
    const journalB = randomUUID();
    const batchA = randomUUID();
    const batchB = randomUUID();
    const allocationA = randomUUID();
    const allocationB = randomUUID();
    const payoutA = randomUUID();

    await prisma.$executeRawUnsafe(`INSERT INTO users (id, phone_e164, updated_at)
      VALUES ($1::uuid, $2, now()), ($3::uuid, $4, now())`,
      actorId, `+919${Date.now().toString().slice(-9)}`, userId, `+918${Date.now().toString().slice(-9)}`);
    await prisma.$executeRawUnsafe(`INSERT INTO partners (id, legal_name, status, updated_at)
      VALUES ($1::uuid, $2, 'ACTIVE', now())`, partnerId, `Historical partner ${suffix}`);
    await prisma.$executeRawUnsafe(`INSERT INTO venues
      (id, partner_id, name, city_code, latitude, longitude, status, policy_version, financial_cutoff_minutes)
      VALUES ($1::uuid, $2::uuid, $3, 'historical-city', 1, 1, 'PUBLISHED', 'historical', 0)`,
      venueId, partnerId, `Historical venue ${suffix}`);
    await prisma.$executeRawUnsafe(`INSERT INTO activities (id, sport_code, name, status)
      VALUES ($1::uuid, $2, $3, 'PUBLISHED')`, activityId, `HIST-${suffix}`, `Historical activity ${suffix}`);
    await prisma.$executeRawUnsafe(`INSERT INTO venue_activities (venue_id, activity_id, status)
      VALUES ($1::uuid, $2::uuid, 'APPROVED')`, venueId, activityId);
    await prisma.$executeRawUnsafe(`INSERT INTO facilities (id, venue_id, activity_id, name, capacity)
      VALUES ($1::uuid, $2::uuid, $3::uuid, 'Historical court', 1)`, facilityId, venueId, activityId);
    await prisma.$executeRawUnsafe(`INSERT INTO slots
      (id, facility_id, starts_at, ends_at, capacity, price_paise)
      VALUES ($1::uuid, $3::uuid, now() - interval '30 days', now() - interval '30 days' + interval '1 hour', 1, $2),
             ($4::uuid, $3::uuid, now() - interval '29 days', now() - interval '29 days' + interval '1 hour', 1, $5)`,
      slotA, 256000, facilityId, slotB, 210000);
    await prisma.$executeRawUnsafe(`INSERT INTO partner_bank_accounts
      (id, partner_id, account_holder_name, bank_name, account_number, account_number_last4,
       ifsc_code, status, is_primary, reviewed_at, beneficiary_approved_at, updated_at)
      VALUES ($1::uuid, $2::uuid, 'Historical Holder', 'Historical Bank', '0000000025', '0025',
       'HIST0000001', 'APPROVED', true, now(), now(), now())`, bankId, partnerId);

    const snapshot = (amount: number, rateBps: number) => ({
      schemaVersion: 2, total: amount, tax: 0,
      financial: {
        slotAmountPaise: amount, netSlotAmountPaise: amount,
        partnerNetBasePaise: amount, discountFunding: 'NONE',
        platformFundedDiscountPaise: 0, partnerFundedDiscountPaise: 0,
        partnerCommission: { policyId: randomUUID(), version: 1, scope: 'GLOBAL',
          rateBps, baseAmountPaise: amount, amountPaise: 0 },
        customerPlatformFee: { policyId: randomUUID(), version: 1, scope: 'GLOBAL',
          rateBps: 0, baseAmountPaise: amount, amountPaise: 0 },
      },
    });
    const snapshotA = snapshot(256000, 0);
    const snapshotB = snapshot(210000, 0);
    await prisma.$executeRawUnsafe(`INSERT INTO bookings
      (id, booking_reference, public_code, user_id, slot_id, status, policy_version,
       subtotal_paise, total_paise, financial_snapshot, starts_at, updated_at)
      VALUES ($1::uuid, $2, $3, $4::uuid, $5::uuid, 'COMPLETED', 'historical', $6, $6, $7::jsonb, now() - interval '30 days', now()),
             ($8::uuid, $9, $10, $4::uuid, $11::uuid, 'COMPLETED', 'historical', $12, $12, $13::jsonb, now() - interval '29 days', now())`,
      bookingA, `HIST-A-${suffix}`, `HIST-A-PUBLIC-${suffix}`, userId, slotA, 256000, JSON.stringify(snapshotA),
      bookingB, `HIST-B-${suffix}`, `HIST-B-PUBLIC-${suffix}`, slotB, 210000, JSON.stringify(snapshotB));
    await prisma.$executeRawUnsafe(`INSERT INTO payments
      (id, booking_id, provider, provider_order_id, provider_payment_id, status, amount_paise,
       captured_at, gateway_settled_at, updated_at)
      VALUES ($1::uuid, $2::uuid, 'historical', $3, $4, 'CAPTURED', $5, now() - interval '30 days', now() - interval '29 days', now()),
             ($6::uuid, $7::uuid, 'historical', $8, $9, 'CAPTURED', $10, now() - interval '29 days', now() - interval '28 days', now())`,
      paymentA, bookingA, `hist-order-${suffix}-a`, `hist-pay-${suffix}-a`, 256000,
      paymentB, bookingB, `hist-order-${suffix}-b`, `hist-pay-${suffix}-b`, 210000);
    const insertJournal = async (journalId: string, bookingId: string, paymentId: string, amount: number, snapshotValue: unknown) => {
      await prisma.$executeRawUnsafe(`INSERT INTO financial_journal_entries
        (id, source_event_key, event_type, booking_id, payment_id, venue_id, partner_id, currency,
         occurred_at, capture_at, discount_funding, tax_treatment, payout_eligible, policy_snapshot)
        VALUES ($1::uuid, $2, 'PAYMENT_CAPTURED', $3::uuid, $4::uuid, $5::uuid, $6::uuid, 'INR',
         now() - interval '30 days', now() - interval '30 days', 'NONE', 'NOT_APPLICABLE', true, $7::jsonb)`,
        journalId, `historical-payment-${paymentId}`, bookingId, paymentId, venueId, partnerId, JSON.stringify(snapshotValue));
      await prisma.$executeRawUnsafe(`INSERT INTO financial_postings
        (id, journal_entry_id, account, amount_paise, currency) VALUES
        ($1::uuid, $2::uuid, 'CUSTOMER_COLLECTION', $3, 'INR'),
        ($4::uuid, $2::uuid, 'PARTNER_ENTITLEMENT', $5, 'INR')`,
        randomUUID(), journalId, amount, randomUUID(), -amount);
    };
    await insertJournal(journalA, bookingA, paymentA, 256000, snapshotA);
    await insertJournal(journalB, bookingB, paymentB, 210000, snapshotB);
    await prisma.$executeRawUnsafe(`INSERT INTO settlement_batches
      (id, idempotency_key, partner_id, bank_account_id, bank_account_version, currency, cycle_date,
       provider, status, amount_paise, eligibility_at, hold_reason, created_at, updated_at)
      VALUES ($1::uuid, $2, $3::uuid, $4::uuid, 1, 'INR', CURRENT_DATE, 'historical', 'COMPLETED', 256000, now(), NULL, now(), now()),
             ($5::uuid, $6, $3::uuid, $4::uuid, 1, 'INR', CURRENT_DATE, 'historical', 'HELD', 210000, now(), 'HISTORICAL_HOLD', now(), now())`,
      batchA, `historical-batch-${suffix}-a`, partnerId, bankId, batchB, `historical-batch-${suffix}-b`);
    await prisma.$executeRawUnsafe(`INSERT INTO settlement_allocations
      (id, batch_id, journal_entry_id, booking_id, venue_id, amount_paise)
      VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid, 256000),
             ($6::uuid, $7::uuid, $8::uuid, $9::uuid, $5::uuid, 210000)`,
      allocationA, batchA, journalA, bookingA, venueId, allocationB, batchB, journalB, bookingB);
    await prisma.$executeRawUnsafe(`INSERT INTO payout_attempts
      (id, batch_id, attempt_number, idempotency_key, provider, status, provider_reference, bank_utr)
      VALUES ($1::uuid, $2::uuid, 1, $3, 'historical', 'CONFIRMED', $4, $5)`,
      payoutA, batchA, `historical-attempt-${suffix}`, `historical-ref-${suffix}`, `historical-utr-${suffix}`);

    const protectedIds = { bookingA, bookingB, journalA, journalB, batchA, batchB, allocationA, allocationB, payoutA };
    const readState = async () => {
      const [bookings, payments, journals, postings, batches, allocations, attempts] = await Promise.all([
        prisma.$queryRaw`SELECT * FROM bookings WHERE id IN (${bookingA}::uuid, ${bookingB}::uuid) ORDER BY id`,
        prisma.$queryRaw`SELECT * FROM payments WHERE id IN (${paymentA}::uuid, ${paymentB}::uuid) ORDER BY id`,
        prisma.$queryRaw`SELECT * FROM financial_journal_entries WHERE id IN (${journalA}::uuid, ${journalB}::uuid) ORDER BY id`,
        prisma.$queryRaw`SELECT * FROM financial_postings WHERE journal_entry_id IN (${journalA}::uuid, ${journalB}::uuid) ORDER BY journal_entry_id, id`,
        prisma.$queryRaw`SELECT * FROM settlement_batches WHERE id IN (${batchA}::uuid, ${batchB}::uuid) ORDER BY id`,
        prisma.$queryRaw`SELECT * FROM settlement_allocations WHERE id IN (${allocationA}::uuid, ${allocationB}::uuid) ORDER BY id`,
        prisma.$queryRaw`SELECT * FROM payout_attempts WHERE id = ${payoutA}::uuid`,
      ]);
      return JSON.stringify(
        { protectedIds, bookings, payments, journals, postings, batches, allocations, attempts },
        (_key, value) => typeof value === 'bigint' ? `${value}n` : value,
      );
    };
    const before = await readState();

    const partnerRoot = '/Users/lalitjangid/Projects/ACTIV/activ-partner-client/activ-backend';
    const { FinancialPoliciesService } = require(`${partnerRoot}/src/modules/financial-policies/financial-policies.service.ts`);
    const { PrismaService: PartnerPrismaService } = require(`${partnerRoot}/src/prisma/prisma.service.ts`);
    const partnerConfig = { get: jest.fn((key: string, fallback?: unknown) => ({
      DATABASE_URL: process.env.ACTIV_PG_TEST_URL, DIRECT_URL: process.env.ACTIV_PG_TEST_URL,
      FINANCIAL_PARTNER_POLICY_SCOPE_APPROVED: 'true', FINANCIAL_POLICY_MAX_RATE_BPS: '10000',
    }[key] ?? fallback)) };
    const partnerPrisma = new PartnerPrismaService(partnerConfig as any);
    await partnerPrisma.$connect();
    const policies = new FinancialPoliciesService(partnerPrisma, partnerConfig as any);
    const future = (days: number) => new Date(Date.now() + days * 86400000).toISOString();
    await policies.create({ policyType: FinancialPolicyType.PARTNER_COMMISSION, scope: FinancialPolicyScope.ACTIVITY, venueId, activityId, rateBps: 500, effectiveFrom: future(1), reason: 'historical preservation 5%' }, actorId);
    await policies.create({ policyType: FinancialPolicyType.PARTNER_COMMISSION, scope: FinancialPolicyScope.ACTIVITY, venueId, activityId, rateBps: 800, effectiveFrom: future(2), reason: 'historical preservation prospective 8%' }, actorId);
    await policies.create({ policyType: FinancialPolicyType.PARTNER_COMMISSION, scope: FinancialPolicyScope.ACTIVITY, venueId, activityId, rateBps: 0, effectiveFrom: future(3), reason: 'historical preservation explicit zero' }, actorId);
    await policies.reset({ policyType: FinancialPolicyType.PARTNER_COMMISSION, scope: FinancialPolicyScope.ACTIVITY, venueId, activityId, mode: 'all', reason: 'historical preservation reset' }, actorId);
    const { PlatformFeesService } = require('../../src/admin/platform-fees.service');
    const fees = new PlatformFeesService(prisma, { get: jest.fn((_key: string, fallback?: unknown) => fallback) } as any);
    await fees.publish(venueId, { rateBps: 200, effectiveFrom: future(4), reason: 'historical preservation fee change' }, actorId);

    const after = await readState();
    expect(after).toBe(before);
    const settlements = await prisma.$queryRaw<Array<{ amount_paise: bigint; status: string }>>`
      SELECT amount_paise, status FROM settlement_batches WHERE id IN (${batchA}::uuid, ${batchB}::uuid) ORDER BY amount_paise DESC`;
    expect(settlements).toEqual([{ amount_paise: 256000n, status: 'COMPLETED' }, { amount_paise: 210000n, status: 'HELD' }]);
    await partnerPrisma.$disconnect();
  });
});
