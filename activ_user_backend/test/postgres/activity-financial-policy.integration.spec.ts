import { randomUUID } from "node:crypto";
import { createHmac } from "node:crypto";
import {
  FinancialPolicyScope,
  FinancialPolicyType,
} from "@prisma/client";
import { PrismaService } from "../../src/database/prisma.service";
import {
  FinancialPolicyService,
  buildFinancialQuote,
} from "../../src/booking/financial-policy.service";
import { BookingService } from "../../src/booking/booking.service";
import { PaymentsService } from "../../src/payments/payments.service";
import { FinancialWorkerService } from "../../src/financial-worker/financial-worker.service";

const describePostgres = process.env.ACTIV_PG_TEST_MARKER ? describe : describe.skip;

describePostgres("activity policy resolution against the shared disposable database", () => {
  let prisma: PrismaService;

  beforeAll(async () => {
    const url = new URL(process.env.ACTIV_PG_TEST_URL ?? "");
    if (url.hostname !== "127.0.0.1" || url.pathname !== `/${process.env.ACTIV_PG_EXPECTED_DATABASE ?? "activ_integration_test"}` || !process.env.ACTIV_PG_TEST_MARKER)
      throw new Error("Isolated test database required");
    prisma = new PrismaService({ datasources: { db: { url: url.toString() } } });
    await prisma.$connect();
  });

  afterAll(async () => prisma?.$disconnect());

  it("resolves the Partner-published activity revision and freezes independent fee amounts", async () => {
    const suffix = randomUUID();
    const partner = await prisma.partner.create({ data: { legalName: `Integration partner ${suffix}`, status: "ACTIVE" } });
    await prisma.partnerBusinessProfile.create({ data: { partnerId: partner.id, businessName: `Integration business ${suffix}`, state: "33", kycStatus: "APPROVED" } });
    const venue = await prisma.venue.create({
      data: { partnerId: partner.id, name: `Integration venue ${suffix}`, cityCode: "integration-city", latitude: 1, longitude: 1, status: "PUBLISHED", policyVersion: "test" },
    });
    const actor = await prisma.user.create({ data: { phoneE164: `+919${Date.now().toString().slice(-9)}`, preferences: { billingStateCode: "33" } } });
    const activity = await prisma.activity.create({ data: { sportCode: suffix, name: `Football ${suffix}`, status: "PUBLISHED" } });
    await prisma.venueActivity.create({ data: { venueId: venue.id, activityId: activity.id, status: "APPROVED" } });
    const partnerBackendRoot = "/Users/lalitjangid/Projects/ACTIV/activ-partner-client/activ-backend";
    const { FinancialPoliciesService } = require(`${partnerBackendRoot}/src/modules/financial-policies/financial-policies.service.ts`);
    const { PrismaService: PartnerPrismaService } = require(`${partnerBackendRoot}/src/prisma/prisma.service.ts`);
    const partnerConfig = {
      get: jest.fn((key: string, fallback?: unknown) => ({
        DATABASE_URL: process.env.ACTIV_PG_TEST_URL,
        DIRECT_URL: process.env.ACTIV_PG_TEST_URL,
        FINANCIAL_PARTNER_POLICY_SCOPE_APPROVED: "true",
        FINANCIAL_POLICY_MAX_RATE_BPS: "10000",
      }[key] ?? fallback)),
    };
    const partnerPrisma = new PartnerPrismaService(partnerConfig as any);
    await partnerPrisma.$connect();
    const partnerPolicies = new FinancialPoliciesService(partnerPrisma, partnerConfig as any);
    const actorId = actor.id;
    const effectiveFrom = new Date(Date.now() - 1_000).toISOString();
    const activityPolicy = await partnerPolicies.create({
      policyType: FinancialPolicyType.PARTNER_COMMISSION,
      scope: FinancialPolicyScope.ACTIVITY,
      venueId: venue.id,
      activityId: activity.id,
      rateBps: 500,
      effectiveFrom,
      reason: "Partner activity integration",
    }, actorId);
    const { PlatformFeesService } = require("../../src/admin/platform-fees.service");
    const userAdminFees = new PlatformFeesService(prisma, {
      get: jest.fn((_key: string, fallback?: unknown) => fallback),
    } as any);
    const feePolicy = await userAdminFees.publish(venue.id, {
      rateBps: 200,
      effectiveFrom,
      reason: "Customer fee integration",
    }, actorId);

    const service = new FinancialPolicyService({
      get: jest.fn((key: string) => key === "FINANCIAL_PARTNER_POLICY_SCOPE_APPROVED" ? "true" : undefined),
    } as any);
    const resolved = await service.resolveForVenue(
      prisma as any,
      venue.id,
      partner.id,
      { countryCode: "IN", stateCode: "test-state", cityCode: "integration-city" },
      activity.id,
      new Date(),
    );
    const quote = buildFinancialQuote(100_000n, 0n, resolved.partnerCommission, resolved.customerPlatformFee);

    expect(resolved.partnerCommission).toMatchObject({ id: activityPolicy.id, scope: FinancialPolicyScope.ACTIVITY, activityId: activity.id, rateBps: 500 });
    expect(resolved.customerPlatformFee).toMatchObject({ id: feePolicy.id, scope: FinancialPolicyScope.VENUE, rateBps: 200 });
    expect(quote.total).toBe(102_000);
    expect(quote.financial.partnerCommission.amountPaise).toBe(5_000);
    expect(quote.financial.customerPlatformFee.amountPaise).toBe(2_000);
    expect(quote.financial.partnerNetBasePaise - quote.financial.partnerCommission.amountPaise).toBe(95_000);
    expect(quote.financial.activityId).toBe(activity.id);

    const facility = await prisma.facility.create({
      data: { venueId: venue.id, activityId: activity.id, name: "Integration Court", capacity: 1 },
    });
    const category = await prisma.partnerServiceCategory.create({
      data: { slug: `integration-${suffix}`, name: `Integration ${suffix}`, status: "APPROVED" },
    });
    const serviceConfig = await prisma.partnerVenueService.create({
      data: {
        venueId: venue.id, facilityId: facility.id, serviceCategoryId: category.id,
        title: "Integration Court", status: "APPROVED", isActive: true,
        bookingConfigEnabled: true, bookingConfigVersion: 1,
        chargeModel: "FLAT", bookingMode: "EXCLUSIVE_RESOURCE", pricingBasis: "SLOT",
        inventoryType: "RESOURCE", resourceType: "Court", resourceLabelSingular: "Court",
        resourceLabelPlural: "Courts", resourceCount: 1, minParticipants: 1,
        maxParticipants: 4, maxParticipantsPerResource: 4, minResourceQuantity: 1,
        maxResourceQuantity: 1, baseSlotMinutes: 60, minDurationMinutes: 60,
        maxDurationMinutes: 60, durationIncrementMinutes: 60, billingIntervalMinutes: 60,
      },
    });
    const startsAt = new Date(Date.now() + 86_400_000);
    const slot = await prisma.slot.create({
      data: { facilityId: facility.id, startsAt, endsAt: new Date(startsAt.getTime() + 3_600_000), capacity: 1, pricePaise: 100_000n },
    });
    const userPolicies = new FinancialPolicyService({ get: jest.fn(() => undefined) } as any);
    const bookingService = new BookingService(prisma, undefined, userPolicies);
    const attempt = await bookingService.createDynamicAttempt(actor.id, randomUUID(), {
      serviceId: serviceConfig.id, startSlotId: slot.id, durationMinutes: 60,
      participantCount: 1, resourceQuantity: 1, configVersion: 1,
    });
    expect(attempt.quote).toMatchObject({ total: 102_000, financial: expect.objectContaining({ activityId: activity.id }) });
    expect((attempt.quote as any).financial.partnerCommission.amountPaise).toBe(5_000);
    expect((attempt.quote as any).financial.customerPlatformFee.amountPaise).toBe(2_000);

    const paymentConfig = {
      get: jest.fn((key: string, fallback?: unknown) => ({
        RAZORPAY_KEY_ID: "test-key", RAZORPAY_KEY_SECRET: "test-secret",
        RAZORPAY_WEBHOOK_SECRET: "test-webhook-secret",
        PAYMENT_WEBHOOK_MAX_ATTEMPTS: "10",
      }[key] ?? fallback)),
    };
    const payments = new PaymentsService(prisma, paymentConfig as any);
    const mockOrder = `order_${suffix}`;
    const mockPayment = `pay_${suffix}`;
    (payments as any).razorpay = {
      orders: { create: jest.fn().mockResolvedValue({ id: mockOrder }) },
      payments: { fetch: jest.fn().mockResolvedValue({
        id: mockPayment, order_id: mockOrder, amount: 102_000, currency: "INR",
        status: "captured", captured: true, created_at: Math.floor(Date.now() / 1000),
      }) },
    };
    const order = await payments.createOrder(actor.id, attempt.attemptId, randomUUID());
    expect(order.amount).toBe(102_000);
    const capturePayload = Buffer.from(JSON.stringify({
      event: "payment.captured",
      payload: { payment: { entity: { id: mockPayment, order_id: mockOrder, amount: 102_000, currency: "INR", created_at: Math.floor(Date.now() / 1000) } } },
    }));
    const signature = createHmac("sha256", "test-webhook-secret").update(capturePayload).digest("hex");
    await payments.handleWebhook(signature, `event_${suffix}`, capturePayload);
    const confirmed = await prisma.payment.findUniqueOrThrow({ where: { id: order.paymentId }, include: { booking: true } });
    expect(confirmed.status).toBe("CAPTURED");
    expect(confirmed.booking.status).toBe("CONFIRMED");
    expect(confirmed.booking.financialSnapshot).toEqual(attempt.quote);

    const workerConfig = { get: jest.fn((key: string, fallback?: unknown) => ({
      SETTLEMENT_PROVIDER: "DISABLED", SETTLEMENT_WORKING_DAYS: "0", PAYOUT_KILL_SWITCH: "true",
    }[key] ?? fallback)) };
    await prisma.venue.update({ where: { id: venue.id }, data: { financialCutoffMinutes: 0 } });
    await prisma.$executeRawUnsafe(`UPDATE partner_business_profiles
      SET business_name = $1, state = '33', kyc_status = 'APPROVED', updated_at = now()
      WHERE partner_id = $2::uuid`, `Business ${suffix}`, partner.id);
    const bankId = randomUUID();
    await prisma.$executeRawUnsafe(`INSERT INTO partner_bank_accounts
      (id, partner_id, account_holder_name, bank_name, account_number, account_number_last4,
       ifsc_code, status, is_primary, reviewed_at, beneficiary_approved_at, updated_at)
      VALUES ($1::uuid, $2::uuid, 'Integration Holder', 'Integration Bank', '0000000001',
       '0001', 'TEST0000001', 'APPROVED', true, now(), now(), now())`, bankId, partner.id);
    await prisma.payment.update({ where: { id: order.paymentId }, data: { capturedAt: new Date(Date.now() - 10 * 86_400_000) } });
    const worker = new FinancialWorkerService(prisma, payments, workerConfig as any);
    await (worker as any).postLedgerEvents();
    const journal = await prisma.financialJournalEntry.findFirstOrThrow({ where: { bookingId: order.bookingId } });
    const postings = await prisma.$queryRaw<Array<{ account: string; amount_paise: bigint }>>`
      SELECT account, amount_paise FROM financial_postings WHERE journal_entry_id = ${journal.id}::uuid`;
    const postingAmounts = new Map(postings.map((posting) => [posting.account, Number(posting.amount_paise)]));
    expect(postingAmounts.get("CUSTOMER_PLATFORM_FEE")).toBe(-2_000);
    expect(postingAmounts.get("PARTNER_COMMISSION")).toBe(-5_000);
    expect(postingAmounts.get("PARTNER_ENTITLEMENT")).toBe(-95_000);
    expect(postingAmounts.get("CUSTOMER_COLLECTION")).toBe(102_000);
    expect(postings.reduce((sum, posting) => sum + Number(posting.amount_paise), 0)).toBe(0);
    await (worker as any).postLedgerEvents();
    expect(await prisma.financialJournalEntry.count({ where: { bookingId: order.bookingId } })).toBe(1);
    await (payments as any).applyGatewaySettlement({
      type: "payment", entity_id: mockPayment, amount: 102_000, currency: "INR",
      settled: true, settled_at: Math.floor((Date.now() - 9 * 86_400_000) / 1000),
      settlement_id: `settlement_${suffix}`, settlement_utr: `utr_${suffix}`,
    });
    await (worker as any).generateSettlementBatches();
    const allocation = await prisma.$queryRaw<Array<{ amount_paise: bigint }>>`
      SELECT amount_paise FROM settlement_allocations WHERE journal_entry_id = ${journal.id}::uuid`;
    expect(allocation).toEqual([{ amount_paise: 95_000n }]);
    const batch = await prisma.$queryRaw<Array<{ amount_paise: bigint; status: string }>>`
      SELECT amount_paise, status FROM settlement_batches WHERE partner_id = ${partner.id}::uuid`;
    expect(batch).toEqual([{ amount_paise: 95_000n, status: "HELD" }]);

    expect(bankId).toBeTruthy();
    await partnerPrisma.$disconnect();
  });

  it.each([
    ["20% commission / 2% fee", 200, 20_000, 2_000, 80_000, 22_000],
    ["20% commission / 5% fee", 500, 20_000, 5_000, 80_000, 25_000],
    ["10% commission / 5% fee", 500, 10_000, 5_000, 90_000, 15_000],
    ["0% commission / 5% fee", 500, 0, 5_000, 100_000, 5_000],
    ["20% commission / 0% fee", 0, 20_000, 0, 80_000, 20_000],
    ["0% commission / 0% fee", 0, 0, 0, 100_000, 0],
  ])("publishes and resolves Phase 3 independence scenario: %s", async (
    _name, feeBps, commissionPaise, feePaise, entitlementPaise, revenuePaise,
  ) => {
    const suffix = randomUUID();
    const partner = await prisma.partner.create({ data: { legalName: `Scenario partner ${suffix}`, status: "ACTIVE" } });
    const venue = await prisma.venue.create({
      data: { partnerId: partner.id, name: `Scenario venue ${suffix}`, cityCode: `scenario-${suffix}`, latitude: 1, longitude: 1, status: "PUBLISHED", policyVersion: "scenario" },
    });
    const activity = await prisma.activity.create({ data: { sportCode: `SC-${suffix}`, name: `Scenario activity ${suffix}`, status: "PUBLISHED" } });
    await prisma.venueActivity.create({ data: { venueId: venue.id, activityId: activity.id, status: "APPROVED" } });
    const actor = await prisma.user.create({ data: { phoneE164: `+917${randomUUID().replace(/\D/g, "").slice(0, 9).padEnd(9, "7")}`, preferences: { billingStateCode: "33" } } });
    const partnerRoot = "/Users/lalitjangid/Projects/ACTIV/activ-partner-client/activ-backend";
    const { FinancialPoliciesService } = require(`${partnerRoot}/src/modules/financial-policies/financial-policies.service.ts`);
    const { PrismaService: PartnerPrismaService } = require(`${partnerRoot}/src/prisma/prisma.service.ts`);
    const config = { get: jest.fn((key: string, fallback?: unknown) => ({
      DATABASE_URL: process.env.ACTIV_PG_TEST_URL, DIRECT_URL: process.env.ACTIV_PG_TEST_URL,
      FINANCIAL_PARTNER_POLICY_SCOPE_APPROVED: "true", FINANCIAL_POLICY_MAX_RATE_BPS: "10000",
    }[key] ?? fallback)) };
    const partnerPrisma = new PartnerPrismaService(config as any);
    await partnerPrisma.$connect();
    try {
      const policies = new FinancialPoliciesService(partnerPrisma, config as any);
      const effectiveFrom = new Date(Date.now() - 1_000).toISOString();
      const commission = await policies.create({
        policyType: FinancialPolicyType.PARTNER_COMMISSION, scope: FinancialPolicyScope.ACTIVITY,
        venueId: venue.id, activityId: activity.id, rateBps: commissionPaise / 10,
        effectiveFrom, reason: `Phase 3 ${_name}`,
      }, actor.id);
      const { PlatformFeesService } = require("../../src/admin/platform-fees.service");
      const fees = new PlatformFeesService(prisma, { get: jest.fn((_key: string, fallback?: unknown) => fallback) } as any);
      const platformFee = await fees.publish(venue.id, { rateBps: feeBps, effectiveFrom, reason: `Phase 3 ${_name}` }, actor.id);
      const resolver = new FinancialPolicyService({ get: jest.fn(() => "true") } as any);
      const resolved = await resolver.resolveForVenue(prisma as any, venue.id, partner.id,
        { countryCode: "IN", stateCode: "scenario-state", cityCode: venue.cityCode }, activity.id, new Date());
      const quote = buildFinancialQuote(100_000n, 0n, resolved.partnerCommission, resolved.customerPlatformFee);
      expect(resolved.partnerCommission.id).toBe(commission.id);
      expect(resolved.customerPlatformFee.id).toBe(platformFee.id);
      expect(quote.total).toBe(100_000 + feePaise);
      expect(quote.financial.partnerCommission.amountPaise).toBe(commissionPaise);
      expect(quote.financial.customerPlatformFee.amountPaise).toBe(feePaise);
      expect(quote.financial.partnerNetBasePaise - quote.financial.partnerCommission.amountPaise).toBe(entitlementPaise);
      expect(quote.financial.partnerCommission.amountPaise + quote.financial.customerPlatformFee.amountPaise).toBe(revenuePaise);
    } finally {
      await partnerPrisma.$disconnect();
    }
  });
});
