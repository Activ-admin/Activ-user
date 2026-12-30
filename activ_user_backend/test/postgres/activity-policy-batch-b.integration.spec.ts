import { randomUUID } from "node:crypto";
import { FinancialPolicyScope, FinancialPolicyType } from "@prisma/client";
import { PrismaService } from "../../src/database/prisma.service";
import { BookingService } from "../../src/booking/booking.service";
import { FinancialPolicyService, buildFinancialQuote } from "../../src/booking/financial-policy.service";
import { PlatformFeesService } from "../../src/admin/platform-fees.service";

const describePostgres = process.env.ACTIV_PG_TEST_MARKER ? describe : describe.skip;
const partnerRoot = "/Users/lalitjangid/Projects/ACTIV/activ-partner-client/activ-backend";

describePostgres("Batch B activity policy acceptance J-L", () => {
  let prisma: PrismaService;

  beforeAll(async () => {
    const url = new URL(process.env.ACTIV_PG_TEST_URL ?? "");
    if (url.hostname !== "127.0.0.1" || url.pathname !== `/${process.env.ACTIV_PG_EXPECTED_DATABASE ?? "activ_integration_test"}`) throw new Error("Isolated test database required");
    prisma = new PrismaService({ datasources: { db: { url: url.toString() } } });
    await prisma.$connect();
  });
  afterAll(async () => prisma?.$disconnect());

  async function partnerPolicies() {
    const { FinancialPoliciesService } = require(`${partnerRoot}/src/modules/financial-policies/financial-policies.service.ts`);
    const { PrismaService: PartnerPrismaService } = require(`${partnerRoot}/src/prisma/prisma.service.ts`);
    const config = { get: jest.fn((key: string, fallback?: unknown) => ({
      DATABASE_URL: process.env.ACTIV_PG_TEST_URL, DIRECT_URL: process.env.ACTIV_PG_TEST_URL,
      FINANCIAL_PARTNER_POLICY_SCOPE_APPROVED: "true", FINANCIAL_POLICY_MAX_RATE_BPS: "10000",
    }[key] ?? fallback)) };
    const db = new PartnerPrismaService(config as any);
    await db.$connect();
    return { service: new FinancialPoliciesService(db, config as any), db };
  }

  async function publishCommission(venueId: string, activityId: string, rateBps: number, effectiveFrom: Date, reason: string) {
    const { service, db } = await partnerPolicies();
    try { return await service.create({ policyType: FinancialPolicyType.PARTNER_COMMISSION, scope: FinancialPolicyScope.ACTIVITY, venueId, activityId, rateBps, effectiveFrom: effectiveFrom.toISOString(), reason }, undefined); }
    finally { await db.$disconnect(); }
  }

  async function fixture(activityCount = 1) {
    const suffix = randomUUID();
    const partner = await prisma.partner.create({ data: { legalName: `Batch B partner ${suffix}`, status: "ACTIVE" } });
    await prisma.partnerBusinessProfile.create({ data: { partnerId: partner.id, businessName: `Batch B business ${suffix}`, state: "33", kycStatus: "APPROVED" } });
    const venue = await prisma.venue.create({ data: { partnerId: partner.id, name: `Batch B venue ${suffix}`, cityCode: `batch-b-${suffix}`, latitude: 1, longitude: 1, status: "PUBLISHED", policyVersion: "batch-b" } });
    const activities = await Promise.all(Array.from({ length: activityCount }, (_, i) => prisma.activity.create({ data: { sportCode: `BB-${suffix}-${i}`, name: `Batch B activity ${suffix}-${i}`, status: "PUBLISHED" } })));
    await prisma.venueActivity.createMany({ data: activities.map((activity) => ({ venueId: venue.id, activityId: activity.id, status: "APPROVED" })) });
    const user = await prisma.user.create({ data: { phoneE164: `+918${suffix.replace(/\D/g, "").slice(0, 9).padEnd(9, "8")}`, preferences: { billingStateCode: "33" } } });
    const facility = await prisma.facility.create({ data: { venueId: venue.id, activityId: activities[0].id, name: "Batch B court", capacity: 1 } });
    const category = await prisma.partnerServiceCategory.create({ data: { slug: `batch-b-${suffix}`, name: `Batch B ${suffix}`, status: "APPROVED" } });
    const service = await prisma.partnerVenueService.create({ data: {
      venueId: venue.id, facilityId: facility.id, serviceCategoryId: category.id, title: "Batch B court", status: "APPROVED", isActive: true,
      bookingConfigEnabled: true, bookingConfigVersion: 1, chargeModel: "FLAT", bookingMode: "EXCLUSIVE_RESOURCE", pricingBasis: "SLOT", inventoryType: "RESOURCE",
      resourceType: "Court", resourceLabelSingular: "Court", resourceLabelPlural: "Courts", resourceCount: 1, minParticipants: 1, maxParticipants: 4,
      maxParticipantsPerResource: 4, minResourceQuantity: 1, maxResourceQuantity: 1, baseSlotMinutes: 60, minDurationMinutes: 60, maxDurationMinutes: 60,
      durationIncrementMinutes: 60, billingIntervalMinutes: 60,
    } });
    const starts = [1, 3, 5].map((days) => new Date(Date.now() + days * 86_400_000));
    const slots = await Promise.all(starts.map((start) => prisma.slot.create({ data: { facilityId: facility.id, startsAt: start, endsAt: new Date(start.getTime() + 3_600_000), capacity: 1, pricePaise: 100_000n } })));
    const feeService = new PlatformFeesService(prisma, { get: jest.fn((_key: string, fallback?: unknown) => fallback) } as any);
    const fee = await feeService.publish(venue.id, { rateBps: 200, effectiveFrom: new Date(Date.now() - 86_400_000).toISOString(), reason: "Batch B fee" }, user.id);
    return { suffix, partner, venue, activities, user, service, slots, fee };
  }

  function resolver() { return new FinancialPolicyService({ get: jest.fn(() => "true") } as any); }
  async function resolved(venueId: string, partnerId: string, activityId: string, at = new Date()) {
    const venue = await prisma.venue.findUniqueOrThrow({ where: { id: venueId } });
    return resolver().resolveForVenue(prisma as any, venueId, partnerId, { countryCode: "IN", stateCode: "batch-state", cityCode: venue.cityCode }, activityId, at);
  }
  async function hold(f: any, slotIndex: number, activityId = f.activities[0].id) {
    const booking = new BookingService(prisma, undefined, resolver());
    const attempt = await booking.createDynamicAttempt(f.user.id, randomUUID(), { serviceId: f.service.id, startSlotId: f.slots[slotIndex].id, durationMinutes: 60, participantCount: 1, resourceQuantity: 1, configVersion: 1 });
    expect(attempt.attemptId).toBeTruthy();
    expect((attempt.quote as any).financial.activityId).toBe(activityId);
    return attempt;
  }

  it("J freezes the original 5% booking while a future 8% revision becomes effective", async () => {
    const f = await fixture();
    const originalRevision = await publishCommission(f.venue.id, f.activities[0].id, 500, new Date(Date.now() - 86_400_000), "J original");
    const original = await hold(f, 0);
    expect((original.quote as any).total).toBe(102000); expect((original.quote as any).financial.partnerCommission.amountPaise).toBe(5000); expect((original.quote as any).financial.customerPlatformFee.amountPaise).toBe(2000);
    const future = new Date(Date.now() + 3_600_000);
    const newRevision = await publishCommission(f.venue.id, f.activities[0].id, 800, future, "J prospective change");
    const before = await resolved(f.venue.id, f.partner.id, f.activities[0].id, new Date(future.getTime() - 1));
    const after = await resolved(f.venue.id, f.partner.id, f.activities[0].id, new Date(future.getTime() + 1));
    expect(before.partnerCommission.id).toBe(originalRevision.id); expect(before.partnerCommission.rateBps).toBe(500);
    expect(after.partnerCommission.id).toBe(newRevision.id); expect(after.partnerCommission.rateBps).toBe(800);
    const newQuote = buildFinancialQuote(100_000n, 0n, after.partnerCommission, after.customerPlatformFee);
    expect(newQuote.total).toBe(102000); expect(newQuote.financial.partnerCommission.amountPaise).toBe(8000); expect(newQuote.financial.partnerNetBasePaise - newQuote.financial.partnerCommission.amountPaise).toBe(92000);
    expect((original.quote as any).total).toBe(102000); expect((original.quote as any).financial.partnerCommission.amountPaise).toBe(5000); expect((original.quote as any).financial.partnerNetBasePaise).toBe(100000);
  });

  it("K changes only the customer platform fee revision", async () => {
    const f = await fixture();
    const commission = await publishCommission(f.venue.id, f.activities[0].id, 500, new Date(Date.now() - 86_400_000), "K commission");
    const original = await hold(f, 0);
    const feeService = new PlatformFeesService(prisma, { get: jest.fn((_key: string, fallback?: unknown) => fallback) } as any);
    const feeRevision = await feeService.publish(f.venue.id, { rateBps: 500, effectiveFrom: new Date(Date.now() - 1_000).toISOString(), reason: "K fee change" }, f.user.id);
    const after = await resolved(f.venue.id, f.partner.id, f.activities[0].id);
    const quote = buildFinancialQuote(100_000n, 0n, after.partnerCommission, after.customerPlatformFee);
    expect(after.partnerCommission.id).toBe(commission.id); expect(after.customerPlatformFee.id).toBe(feeRevision.id);
    expect(quote.total).toBe(105000); expect(quote.financial.partnerCommission.amountPaise).toBe(5000); expect(quote.financial.customerPlatformFee.amountPaise).toBe(5000); expect(quote.financial.partnerNetBasePaise - quote.financial.partnerCommission.amountPaise).toBe(95000);
    expect((original.quote as any).total).toBe(102000); expect((original.quote as any).financial.partnerCommission.amountPaise).toBe(5000); expect((original.quote as any).financial.customerPlatformFee.amountPaise).toBe(2000);
  });

  it("L resets activity zero to venue inheritance without changing Activity B", async () => {
    const f = await fixture(2);
    const venueRevision = await (async () => { const { service, db } = await partnerPolicies(); try { return await service.create({ policyType: FinancialPolicyType.PARTNER_COMMISSION, scope: FinancialPolicyScope.VENUE, venueId: f.venue.id, rateBps: 1000, effectiveFrom: new Date(Date.now() - 86_400_000).toISOString(), reason: "L venue" }, undefined); } finally { await db.$disconnect(); } })();
    const zero = await publishCommission(f.venue.id, f.activities[0].id, 0, new Date(Date.now() - 86_400_000), "L zero");
    const b = await publishCommission(f.venue.id, f.activities[1].id, 200, new Date(Date.now() - 86_400_000), "L B");
    const original = await hold(f, 0, f.activities[0].id);
    const { service, db } = await partnerPolicies();
    let reset: any;
    try { reset = await service.reset({ policyType: FinancialPolicyType.PARTNER_COMMISSION, scope: FinancialPolicyScope.ACTIVITY, venueId: f.venue.id, activityId: f.activities[0].id, mode: "all", reason: "L reset" }, undefined); } finally { await db.$disconnect(); }
    expect(reset.current?.id ?? reset.cancelledFuture?.[0]?.id).toBe(zero.id);
    const after = await resolved(f.venue.id, f.partner.id, f.activities[0].id);
    const bAfter = await resolved(f.venue.id, f.partner.id, f.activities[1].id);
    const q = buildFinancialQuote(100_000n, 0n, after.partnerCommission, after.customerPlatformFee);
    expect(after.partnerCommission.id).toBe(venueRevision.id); expect(after.partnerCommission.scope).toBe("VENUE"); expect(q.financial.partnerCommission.amountPaise).toBe(10000);
    expect(bAfter.partnerCommission.id).toBe(b.id); expect(bAfter.partnerCommission.rateBps).toBe(200); expect((original.quote as any).total).toBe(102000); expect((original.quote as any).financial.partnerCommission.amountPaise).toBe(0);
  });
});
