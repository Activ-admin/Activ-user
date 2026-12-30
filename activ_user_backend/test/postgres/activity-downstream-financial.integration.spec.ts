import { createHmac, randomUUID } from "node:crypto";
import { FinancialPolicyScope, FinancialPolicyType } from "@prisma/client";
import { PrismaService } from "../../src/database/prisma.service";
import { BookingService } from "../../src/booking/booking.service";
import { FinancialPolicyService } from "../../src/booking/financial-policy.service";
import { PaymentsService } from "../../src/payments/payments.service";
import { FinancialWorkerService } from "../../src/financial-worker/financial-worker.service";

const describePostgres = process.env.ACTIV_PG_TEST_MARKER ? describe : describe.skip;

type Funding = "NONE" | "PARTNER" | "PLATFORM";
type Scenario = "M" | "N" | "O1" | "O2" | "ZERO" | "INHERITED" | "FROZEN";

describePostgres("Phase 4 downstream activity financial acceptance", () => {
  let prisma: PrismaService;
  const partnerConfig = { get: jest.fn((_key: string, fallback?: unknown) => fallback) };

  beforeAll(async () => {
    const url = new URL(process.env.ACTIV_PG_TEST_URL ?? "");
    if (url.hostname !== "127.0.0.1" || url.pathname !== `/${process.env.ACTIV_PG_EXPECTED_DATABASE ?? "activ_integration_test"}` || !process.env.ACTIV_PG_TEST_MARKER)
      throw new Error("Isolated PostgreSQL database required");
    prisma = new PrismaService({ datasources: { db: { url: url.toString() } } });
    await prisma.$connect();
  });
  afterAll(async () => prisma?.$disconnect());

  async function fixture(mode: "resource" | "participant" = "resource", label = "") {
    const suffix = randomUUID();
    const partner = await prisma.partner.create({ data: { legalName: `Phase 4 ${label} partner ${suffix}`, status: "ACTIVE" } });
    await prisma.partnerBusinessProfile.create({ data: { partnerId: partner.id, businessName: `Phase 4 ${label} business ${suffix}`, state: "33", kycStatus: "APPROVED" } });
    const venue = await prisma.venue.create({ data: { partnerId: partner.id, name: `Phase 4 ${label} venue ${suffix}`, cityCode: `phase4-${suffix}`, latitude: 1, longitude: 1, status: "PUBLISHED", policyVersion: "phase4" } });
    const activity = await prisma.activity.create({ data: { sportCode: `P4-${suffix}`, name: `Phase 4 activity ${suffix}`, status: "PUBLISHED" } });
    await prisma.venueActivity.create({ data: { venueId: venue.id, activityId: activity.id, status: "APPROVED" } });
    const user = await prisma.user.create({ data: { phoneE164: `+917${suffix.replace(/\D/g, "").slice(0, 9).padEnd(9, "7")}`, preferences: { billingStateCode: "33" } } });
    const facility = await prisma.facility.create({ data: { venueId: venue.id, activityId: activity.id, name: "Phase 4 facility", capacity: mode === "participant" ? 8 : 1 } });
    const category = await prisma.partnerServiceCategory.create({ data: { slug: `p4-${suffix}`, name: `Phase 4 ${suffix}`, status: "APPROVED" } });
    const service = await prisma.partnerVenueService.create({ data: {
      venueId: venue.id, facilityId: facility.id, serviceCategoryId: category.id, title: "Phase 4 service", status: "APPROVED", isActive: true,
      bookingConfigEnabled: true, bookingConfigVersion: 1, chargeModel: mode === "participant" ? "PER_PERSON" : "FLAT", bookingMode: mode === "participant" ? "SHARED_CAPACITY" : "EXCLUSIVE_RESOURCE", pricingBasis: "SLOT", inventoryType: mode === "participant" ? "PARTICIPANT" : "RESOURCE",
      resourceType: "Court", resourceLabelSingular: "Court", resourceLabelPlural: "Courts", resourceCount: 1, minParticipants: 1, maxParticipants: 8, maxParticipantsPerResource: 8,
      minResourceQuantity: 1, maxResourceQuantity: 1, baseSlotMinutes: 60, minDurationMinutes: 60, maxDurationMinutes: 180, durationIncrementMinutes: 60, billingIntervalMinutes: 60,
    } });
    const slotCount = label === "M" ? 3 : 1;
    const starts = Array.from({ length: slotCount }, (_, i) => new Date(Date.now() + (i + 2) * 3_600_000));
    const slots = await Promise.all(starts.map((start) => prisma.slot.create({ data: { facilityId: facility.id, startsAt: start, endsAt: new Date(start.getTime() + 3_600_000), capacity: mode === "participant" ? 8 : 1, pricePaise: label === "M" || mode === "participant" ? 50_000n : 100_000n } })));
    return { suffix, partner, venue, activity, user, service, slots };
  }

  async function publishCommission(f: any, rateBps: number, scope: FinancialPolicyScope = FinancialPolicyScope.ACTIVITY, effectiveFrom = new Date(Date.now() - 86_400_000)) {
    return prisma.financialPolicyRevision.create({ data: { id: randomUUID(), policyType: FinancialPolicyType.PARTNER_COMMISSION, scope, venueId: f.venue.id, ...(scope === FinancialPolicyScope.ACTIVITY ? { activityId: f.activity.id } : {}), rateBps, version: 1, effectiveFrom, reason: `Phase 4 ${rateBps} bps` } });
  }

  async function hold(f: any, durationMinutes: number, participantCount: number, label: string) {
    const fee = new (require("../../src/admin/platform-fees.service").PlatformFeesService)(prisma, { get: jest.fn((_key: string, fallback?: unknown) => fallback) });
    await fee.publish(f.venue.id, { rateBps: 200, effectiveFrom: new Date(Date.now() - 86_400_000).toISOString(), reason: `Phase 4 ${label} fee` }, f.user.id);
    const attempt = await new BookingService(prisma, undefined, new FinancialPolicyService({ get: jest.fn(() => "true") } as any)).createDynamicAttempt(f.user.id, randomUUID(), {
      serviceId: f.service.id, startSlotId: f.slots[0].id, durationMinutes, participantCount, resourceQuantity: 1, configVersion: 1,
    });
    return attempt;
  }

  async function captureAndSettle(f: any, attempt: any, label: string, expected: { total: number; fee: number; commission: number; entitlement: number; funding: Funding }) {
    const config = { get: jest.fn((key: string, fallback?: unknown) => ({
      RAZORPAY_KEY_ID: "phase4-key", RAZORPAY_KEY_SECRET: "phase4-secret", RAZORPAY_WEBHOOK_SECRET: "phase4-webhook",
      SETTLEMENT_PROVIDER: "DISABLED", SETTLEMENT_WORKING_DAYS: "0", PAYOUT_KILL_SWITCH: "true",
    }[key] ?? fallback)) };
    const payments = new PaymentsService(prisma, config as any);
    const orderId = `order_phase4_${label}_${f.suffix}`;
    const paymentId = `pay_phase4_${label}_${f.suffix}`;
    (payments as any).razorpay = {
      orders: { create: jest.fn().mockResolvedValue({ id: orderId }) },
      payments: { fetch: jest.fn().mockResolvedValue({ id: paymentId, order_id: orderId, amount: expected.total, currency: "INR", status: "captured", captured: true, created_at: Math.floor(Date.now() / 1000) }) },
    };
    const order = await payments.createOrder(f.user.id, attempt.attemptId, randomUUID());
    expect(order.amount).toBe(expected.total);
    const booking = await prisma.booking.findUniqueOrThrow({ where: { id: order.bookingId }, include: { allocations: true } });
    expect(booking.financialSnapshot).toEqual(attempt.quote);
    expect(booking.allocations).toHaveLength(label === "M" ? 3 : 1);

    const payload = Buffer.from(JSON.stringify({ event: "payment.captured", payload: { payment: { entity: { id: paymentId, order_id: orderId, amount: expected.total, currency: "INR", created_at: Math.floor(Date.now() / 1000) } } } }));
    const signature = createHmac("sha256", "phase4-webhook").update(payload).digest("hex");
    await payments.handleWebhook(signature, `event_phase4_${label}_${f.suffix}`, payload);
    await payments.handleWebhook(signature, `event_phase4_${label}_${f.suffix}`, payload);
    const captured = await prisma.payment.findUniqueOrThrow({ where: { id: order.paymentId } });
    expect(captured.status).toBe("CAPTURED");
    expect(await prisma.couponRedemption.count({ where: { bookingId: order.bookingId } })).toBe(expected.funding === "NONE" ? 0 : 1);

    await prisma.venue.update({ where: { id: f.venue.id }, data: { financialCutoffMinutes: 0 } });
    await prisma.$executeRawUnsafe(`UPDATE partner_business_profiles SET business_name = $1, state = '33', kyc_status = 'APPROVED', updated_at = now() WHERE partner_id = $2::uuid`, `Phase4 downstream ${label} ${f.suffix}`, f.partner.id);
    const bankId = randomUUID();
    await prisma.$executeRawUnsafe(`INSERT INTO partner_bank_accounts (id, partner_id, account_holder_name, bank_name, account_number, account_number_last4, ifsc_code, status, is_primary, reviewed_at, beneficiary_approved_at, updated_at) VALUES ($1::uuid, $2::uuid, 'Phase 4 Holder', 'Phase 4 Bank', '0000000001', '0001', 'PHASE400001', 'APPROVED', true, now(), now(), now())`, bankId, f.partner.id);
    await prisma.payment.update({ where: { id: order.paymentId }, data: { capturedAt: new Date(Date.now() - 10 * 86_400_000) } });
    const worker = new FinancialWorkerService(prisma, payments, config as any);
    await new Promise((resolve) => setTimeout(resolve, 1_100));
    await (worker as any).postLedgerEvents();
    await (worker as any).postLedgerEvents();
    const journals = await prisma.financialJournalEntry.findMany({ where: { bookingId: order.bookingId } });
    expect(journals).toHaveLength(1);
    const postings = await prisma.$queryRaw<Array<{ account: string; amount_paise: bigint }>>`SELECT account, amount_paise FROM financial_postings WHERE journal_entry_id = ${journals[0].id}::uuid`;
    const amounts = new Map(postings.map((p) => [p.account, Number(p.amount_paise)]));
    expect(amounts.get("CUSTOMER_COLLECTION")).toBe(expected.total);
    expect(amounts.get("CUSTOMER_PLATFORM_FEE")).toBe(-expected.fee);
    if (expected.commission > 0) expect(amounts.get("PARTNER_COMMISSION")).toBe(-expected.commission);
    expect(amounts.get("PARTNER_ENTITLEMENT")).toBe(-expected.entitlement);
    if (expected.funding === "PLATFORM") expect(amounts.get("PLATFORM_DISCOUNT_FUNDING")).toBe(10_000);
    expect(postings.reduce((sum, p) => sum + Number(p.amount_paise), 0)).toBe(0);
    await (payments as any).applyGatewaySettlement({ type: "payment", entity_id: paymentId, amount: expected.total, currency: "INR", settled: true, settled_at: Math.floor((Date.now() - 9 * 86_400_000) / 1000), settlement_id: `settlement_phase4_${label}_${f.suffix}`, settlement_utr: `utr_phase4_${label}_${f.suffix}` });
    await (worker as any).generateSettlementBatches();
    const allocation = await prisma.$queryRaw<Array<{ amount_paise: bigint; booking_id: string }>>`SELECT amount_paise, booking_id FROM settlement_allocations WHERE journal_entry_id = ${journals[0].id}::uuid`;
    expect(allocation).toEqual([{ amount_paise: BigInt(expected.entitlement), booking_id: order.bookingId }]);
    const batch = await prisma.$queryRaw<Array<{ amount_paise: bigint; status: string }>>`SELECT amount_paise, status FROM settlement_batches WHERE partner_id = ${f.partner.id}::uuid ORDER BY created_at DESC LIMIT 1`;
    expect(batch).toEqual([{ amount_paise: BigInt(expected.entitlement), status: "HELD" }]);
    return { order, journal: journals[0], batch: batch[0], bankId };
  }

  async function couponScenario(funding: "PARTNER" | "PLATFORM") {
    const f = await fixture("resource", funding === "PARTNER" ? "O1" : "O2");
    await publishCommission(f, 500);
    const attempt = await hold(f, 60, 1, funding === "PARTNER" ? "O1" : "O2");
    await prisma.slot.update({ where: { id: f.slots[0].id }, data: { pricePaise: 100_000n } });
    const coupon = await prisma.coupon.create({ data: { code: `P4-${funding}-${f.user.id.slice(0, 8)}`.toUpperCase(), amountOffPaise: 10_000n, minBookingPaise: 0n, startsAt: new Date(Date.now() - 86_400_000), endsAt: new Date(Date.now() + 86_400_000), perUserLimit: 100, maxRedemptions: 100, discountFunding: funding } });
    const updated = await new BookingService(prisma, undefined, new FinancialPolicyService({ get: jest.fn(() => "true") } as any)).applyCoupon(f.user.id, attempt.attemptId, randomUUID(), coupon.code);
    const quote = updated.quote as any;
    expect(quote.financial.discountFunding).toBe(funding);
    expect(quote.financial.partnerFundedDiscountPaise).toBe(funding === "PARTNER" ? 10_000 : 0);
    expect(quote.financial.platformFundedDiscountPaise).toBe(funding === "PLATFORM" ? 10_000 : 0);
    expect(quote.financial.partnerNetBasePaise).toBe(funding === "PARTNER" ? 90_000 : 100_000);
    expect(quote.financial.partnerCommission.amountPaise).toBe(funding === "PARTNER" ? 4_500 : 5_000);
    expect(quote.financial.partnerNetBasePaise - quote.financial.partnerCommission.amountPaise).toBe(funding === "PARTNER" ? 85_500 : 95_000);
    return captureAndSettle(f, updated, funding === "PARTNER" ? "O1" : "O2", { total: quote.total, fee: quote.financial.customerPlatformFee.amountPaise, commission: quote.financial.partnerCommission.amountPaise, entitlement: quote.financial.partnerEntitlementPaise ?? quote.financial.partnerNetBasePaise - quote.financial.partnerCommission.amountPaise, funding });
  }

  it("executes M multi-slot booking through capture, ledger, settlement and native-reporting evidence", async () => {
    const f = await fixture("resource", "M"); await publishCommission(f, 500);
    const attempt = await hold(f, 180, 1, "M");
    expect(attempt.quote).toMatchObject({ subtotal: 150_000, total: 153_540 });
    expect((attempt.quote as any).financial.partnerCommission.amountPaise).toBe(7_500);
    expect((attempt.quote as any).financial.customerPlatformFee.amountPaise).toBe(3_000);
    await captureAndSettle(f, attempt, "M", { total: 153_540, fee: 3_000, commission: 7_500, entitlement: 141_150, funding: "NONE" });
  });

  it("executes N participant booking through capture, ledger, settlement and reporting evidence", async () => {
    const f = await fixture("participant", "N"); await publishCommission(f, 500);
    const attempt = await hold(f, 60, 4, "N");
    expect(attempt.participantCount).toBe(4);
    expect(attempt.quote).toMatchObject({ subtotal: 200_000, total: 204_720 });
    await captureAndSettle(f, attempt, "N", { total: 204_720, fee: 4_000, commission: 10_000, entitlement: 188_200, funding: "NONE" });
  });

  it("executes O1 and O2 coupon funding through capture, redemption, ledger and settlement", async () => {
    await couponScenario("PARTNER");
    await couponScenario("PLATFORM");
  });

  it("executes explicit zero and inherited venue commission through capture and settlement", async () => {
    const zero = await fixture("resource", "ZERO"); await publishCommission(zero, 1000, FinancialPolicyScope.VENUE); await publishCommission(zero, 0);
    const zeroAttempt = await hold(zero, 60, 1, "ZERO");
    expect((zeroAttempt.quote as any).financial.partnerCommission.amountPaise).toBe(0);
    await captureAndSettle(zero, zeroAttempt, "ZERO", { total: 102_360, fee: 2_000, commission: 0, entitlement: 100_000, funding: "NONE" });

    const inherited = await fixture("resource", "INHERITED"); await publishCommission(inherited, 800, FinancialPolicyScope.VENUE);
    const inheritedAttempt = await hold(inherited, 60, 1, "INHERITED");
    expect((inheritedAttempt.quote as any).financial.partnerCommission.scope).toBe(FinancialPolicyScope.VENUE);
    expect((inheritedAttempt.quote as any).financial.partnerCommission.amountPaise).toBe(8_000);
    await captureAndSettle(inherited, inheritedAttempt, "INHERITED", { total: 102_360, fee: 2_000, commission: 8_000, entitlement: 90_560, funding: "NONE" });
  });

  it("captures a frozen 5% booking unchanged after an 8% revision becomes effective", async () => {
    const f = await fixture("resource", "FROZEN"); const original = await publishCommission(f, 500);
    const attempt = await hold(f, 60, 1, "FROZEN");
    const future = new Date(Date.now() + 3_600_000);
    await prisma.financialPolicyRevision.update({ where: { id: original.id }, data: { effectiveTo: future } });
    await prisma.financialPolicyRevision.create({ data: { id: randomUUID(), policyType: FinancialPolicyType.PARTNER_COMMISSION, scope: FinancialPolicyScope.ACTIVITY, venueId: f.venue.id, activityId: f.activity.id, rateBps: 800, version: 2, effectiveFrom: future, reason: "Phase 4 future 800 bps" } });
    expect((attempt.quote as any).financial.partnerCommission.rateBps).toBe(500);
    expect((attempt.quote as any).financial.partnerCommission.amountPaise).toBe(5_000);
    await captureAndSettle(f, attempt, "FROZEN", { total: 102_360, fee: 2_000, commission: 5_000, entitlement: 94_100, funding: "NONE" });
  });

  it("runs fixed 18% GST through quote, capture, worker, ledger and settlement", async () => {
    const previous = {
      enabled: process.env.FINANCIAL_GST_ENABLED,
      jurisdiction: process.env.GST_TAX_JURISDICTION,
      recipient: process.env.GST_RECIPIENT_CLASSIFICATION,
      profile: process.env.GST_SUPPLIER_TAX_PROFILE_VERSION,
    };
    process.env.FINANCIAL_GST_ENABLED = "true";
    process.env.GST_TAX_JURISDICTION = "INTRA_STATE";
    process.env.GST_RECIPIENT_CLASSIFICATION = "B2B";
    process.env.GST_SUPPLIER_TAX_PROFILE_VERSION = "test-supplier-v1";
    try {
      const f = await fixture("resource", "GST");
      await publishCommission(f, 2_000);
      const attempt = await hold(f, 60, 1, "GST");
      const quote = attempt.quote as any;
      expect(quote.schemaVersion).toBe(3);
      expect(quote.total).toBe(102_360);
      expect(quote.gst).toMatchObject({ rateBps: 1_800, totalGstPaise: 3_960, jurisdiction: "INTRA_STATE" });
      expect(quote.gst.partnerCommission.totalPaise).toBe(3_600);
      expect(quote.gst.customerPlatformFee.totalPaise).toBe(360);
      expect(quote.financial.partnerEntitlementPaise).toBe(76_400);
      const result = await captureAndSettle(f, attempt, "GST", { total: 102_360, fee: 2_000, commission: 20_000, entitlement: 76_400, funding: "NONE" });
      const gstPostings = await prisma.$queryRaw<Array<{ account: string; amount_paise: bigint }>>`SELECT account, amount_paise FROM financial_postings WHERE journal_entry_id = ${result.journal.id}::uuid AND account IN ('GST_ON_PARTNER_COMMISSION', 'GST_ON_PLATFORM_FEE') ORDER BY account`;
      expect(gstPostings).toEqual([
        { account: "GST_ON_PARTNER_COMMISSION", amount_paise: 3_600n },
        { account: "GST_ON_PLATFORM_FEE", amount_paise: -360n },
      ]);
      const partnerCoupon = await couponScenario("PARTNER");
      expect(partnerCoupon.batch.amount_paise).toBe(84_690n);
      const platformCoupon = await couponScenario("PLATFORM");
      expect(platformCoupon.batch.amount_paise).toBe(94_100n);
    } finally {
      for (const [key, value] of Object.entries({
        FINANCIAL_GST_ENABLED: previous.enabled,
        GST_TAX_JURISDICTION: previous.jurisdiction,
        GST_RECIPIENT_CLASSIFICATION: previous.recipient,
        GST_SUPPLIER_TAX_PROFILE_VERSION: previous.profile,
      })) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });
});
