import { randomUUID } from "node:crypto";
import { FinancialPolicyScope, FinancialPolicyType } from "@prisma/client";
import { PrismaService } from "../../src/database/prisma.service";
import { BookingService } from "../../src/booking/booking.service";
import { FinancialPolicyService, buildFinancialQuote } from "../../src/booking/financial-policy.service";
import { PlatformFeesService } from "../../src/admin/platform-fees.service";

const describePostgres = process.env.ACTIV_PG_TEST_MARKER ? describe : describe.skip;

describePostgres("Batch C activity policy acceptance M-P", () => {
  let prisma: PrismaService;
  beforeAll(async () => { const url = new URL(process.env.ACTIV_PG_TEST_URL ?? ""); if (url.hostname !== "127.0.0.1" || url.pathname !== `/${process.env.ACTIV_PG_EXPECTED_DATABASE ?? "activ_integration_test"}`) throw new Error("Isolated test database required"); prisma = new PrismaService({ datasources: { db: { url: url.toString() } } }); await prisma.$connect(); });
  afterAll(async () => prisma?.$disconnect());

  async function fixture(mode: "resource" | "participant" = "resource") {
    const suffix = randomUUID();
    const partner = await prisma.partner.create({ data: { legalName: `Batch C partner ${suffix}`, status: "ACTIVE" } });
    await prisma.partnerBusinessProfile.create({ data: { partnerId: partner.id, businessName: `Batch C business ${suffix}`, state: "33", kycStatus: "APPROVED" } });
    const venue = await prisma.venue.create({ data: { partnerId: partner.id, name: `Batch C venue ${suffix}`, cityCode: `batch-c-${suffix}`, latitude: 1, longitude: 1, status: "PUBLISHED", policyVersion: "batch-c" } });
    const activity = await prisma.activity.create({ data: { sportCode: `BC-${suffix}`, name: `Batch C activity ${suffix}`, status: "PUBLISHED" } });
    await prisma.venueActivity.create({ data: { venueId: venue.id, activityId: activity.id, status: "APPROVED" } });
    const user = await prisma.user.create({ data: { phoneE164: `+917${suffix.replace(/\D/g, "").slice(0, 9).padEnd(9, "7") }`, preferences: { billingStateCode: "33" } } });
    const facility = await prisma.facility.create({ data: { venueId: venue.id, activityId: activity.id, name: "Batch C facility", capacity: mode === "participant" ? 8 : 1 } });
    const category = await prisma.partnerServiceCategory.create({ data: { slug: `bc-${suffix}`, name: `Batch C ${suffix}`, status: "APPROVED" } });
    const service = await prisma.partnerVenueService.create({ data: {
      venueId: venue.id, facilityId: facility.id, serviceCategoryId: category.id, title: "Batch C service", status: "APPROVED", isActive: true,
      bookingConfigEnabled: true, bookingConfigVersion: 1, chargeModel: mode === "participant" ? "PER_PERSON" : "FLAT", bookingMode: mode === "participant" ? "SHARED_CAPACITY" : "EXCLUSIVE_RESOURCE", pricingBasis: "SLOT", inventoryType: mode === "participant" ? "PARTICIPANT" : "RESOURCE",
      resourceType: "Court", resourceLabelSingular: "Court", resourceLabelPlural: "Courts", resourceCount: 1, minParticipants: 1, maxParticipants: 8, maxParticipantsPerResource: 8,
      minResourceQuantity: 1, maxResourceQuantity: 1, baseSlotMinutes: 60, minDurationMinutes: 60, maxDurationMinutes: 180, durationIncrementMinutes: 60, billingIntervalMinutes: 60,
    } });
    const starts = [0, 1, 2].map((i) => new Date(Date.now() + (i + 2) * 3_600_000));
    const slots = await Promise.all(starts.map((start) => prisma.slot.create({ data: { facilityId: facility.id, startsAt: start, endsAt: new Date(start.getTime() + 3_600_000), capacity: mode === "participant" ? 8 : 1, pricePaise: 50_000n } })));
    const fee = await new PlatformFeesService(prisma, { get: jest.fn((_key: string, fallback?: unknown) => fallback) } as any).publish(venue.id, { rateBps: 200, effectiveFrom: new Date(Date.now() - 86_400_000).toISOString(), reason: "Batch C fee" }, user.id);
    const commission = await prisma.financialPolicyRevision.create({ data: { id: randomUUID(), policyType: FinancialPolicyType.PARTNER_COMMISSION, scope: FinancialPolicyScope.ACTIVITY, venueId: venue.id, activityId: activity.id, rateBps: 500, version: 1, effectiveFrom: new Date(Date.now() - 86_400_000), reason: "Batch C commission" } });
    return { partner, venue, activity, user, service, slots, fee, commission };
  }
  const bookingService = (db: PrismaService) => new BookingService(db, undefined, new FinancialPolicyService({ get: jest.fn(() => "true") } as any));

  it("M performs an actual three-slot hold with one frozen financial quote", async () => {
    const f = await fixture();
    const attempt = await bookingService(prisma).createDynamicAttempt(f.user.id, randomUUID(), { serviceId: f.service.id, startSlotId: f.slots[0].id, durationMinutes: 180, participantCount: 1, resourceQuantity: 1, configVersion: 1 });
    expect(attempt.quote).toMatchObject({ subtotal: 150000, total: 153000 });
    expect((attempt.quote as any).financial.partnerCommission.amountPaise).toBe(7500); expect((attempt.quote as any).financial.customerPlatformFee.amountPaise).toBe(3000);
    const allocations = await prisma.bookingAttemptAllocation.findMany({ where: { attemptId: attempt.attemptId }, orderBy: { slot: { startsAt: "asc" } } });
    expect(allocations).toHaveLength(3); expect(allocations.map((a) => a.slotId)).toEqual(f.slots.map((s) => s.id)); expect((attempt.quote as any).financial.partnerNetBasePaise - (attempt.quote as any).financial.partnerCommission.amountPaise).toBe(142500);
  });

  it("N prices four actual participants through the dynamic booking service", async () => {
    const f = await fixture("participant");
    const attempt = await bookingService(prisma).createDynamicAttempt(f.user.id, randomUUID(), { serviceId: f.service.id, startSlotId: f.slots[0].id, durationMinutes: 60, participantCount: 4, resourceQuantity: 1, configVersion: 1 });
    expect(attempt.quote).toMatchObject({ subtotal: 200000, total: 204000 }); expect((attempt.quote as any).financial.partnerCommission.amountPaise).toBe(10000); expect((attempt.quote as any).financial.customerPlatformFee.amountPaise).toBe(4000); expect(attempt.participantCount).toBe(4);
    await expect(bookingService(prisma).createDynamicAttempt(f.user.id, randomUUID(), { serviceId: f.service.id, startSlotId: f.slots[1].id, durationMinutes: 60, participantCount: 9, resourceQuantity: 1, configVersion: 1 })).rejects.toThrow(/Participant count/);
  });

  it.each(["PARTNER", "PLATFORM"])("O applies %s coupon funding through the actual coupon endpoint", async (funding) => {
    const f = await fixture();
    await prisma.slot.update({ where: { id: f.slots[0].id }, data: { pricePaise: 100_000n } });
    const attempt = await bookingService(prisma).createDynamicAttempt(f.user.id, randomUUID(), { serviceId: f.service.id, startSlotId: f.slots[0].id, durationMinutes: 60, participantCount: 1, resourceQuantity: 1, configVersion: 1 });
    const couponCode = `BC-${funding}-${f.user.id.slice(0, 8)}`.toUpperCase();
    const coupon = await prisma.coupon.create({ data: { code: couponCode, amountOffPaise: 10_000n, minBookingPaise: 0n, startsAt: new Date(Date.now() - 10 * 86_400_000), endsAt: new Date(Date.now() + 10 * 86_400_000), perUserLimit: 100, maxRedemptions: 100, discountFunding: funding } });
    const updated = await bookingService(prisma).applyCoupon(f.user.id, attempt.attemptId, `bc-${funding}-${f.user.id.slice(0, 8)}`, coupon.code);
    const quote = (updated as any).quote;
    const financial = quote.financial;
    const expectedPartnerBase = funding === "PARTNER" ? 90_000 : 100_000;
    const expectedCommission = funding === "PARTNER" ? 4_500 : 5_000;
    expect(quote).toMatchObject({ subtotal: 100_000, discount: 10_000, fees: 1_800, total: 91_800 });
    expect(financial).toMatchObject({ discountFunding: funding, platformFundedDiscountPaise: funding === "PLATFORM" ? 10_000 : 0, partnerFundedDiscountPaise: funding === "PARTNER" ? 10_000 : 0, partnerNetBasePaise: expectedPartnerBase });
    expect(financial.partnerCommission).toMatchObject({ baseAmountPaise: expectedPartnerBase, amountPaise: expectedCommission });
    expect(financial.partnerNetBasePaise - financial.partnerCommission.amountPaise).toBe(funding === "PARTNER" ? 85_500 : 95_000);
    const persisted = await prisma.bookingAttempt.findUnique({ where: { id: attempt.attemptId }, select: { quoteSnapshot: true, couponId: true } });
    expect(persisted?.couponId).toBe(coupon.id);
    expect(persisted?.quoteSnapshot).toEqual(quote);
  });

  it("P rejects invalid venue/activity identity at booking and preserves valid policy targets", async () => {
    const a = await fixture(); const b = await fixture();
    await expect(bookingService(prisma).createDynamicAttempt(a.user.id, randomUUID(), { serviceId: a.service.id, startSlotId: b.slots[0].id, durationMinutes: 60, participantCount: 1, resourceQuantity: 1, configVersion: 1 })).rejects.toThrow();
    await expect(prisma.financialPolicyRevision.create({ data: { id: randomUUID(), policyType: FinancialPolicyType.PARTNER_COMMISSION, scope: FinancialPolicyScope.ACTIVITY, venueId: a.venue.id, activityId: b.activity.id, rateBps: 500, version: 1, effectiveFrom: new Date(Date.now() - 86_400_000), reason: "invalid cross venue" } })).rejects.toThrow();
    const valid = await bookingService(prisma).createDynamicAttempt(a.user.id, randomUUID(), { serviceId: a.service.id, startSlotId: a.slots[0].id, durationMinutes: 60, participantCount: 1, resourceQuantity: 1, configVersion: 1 });
    expect((valid.quote as any).financial.activityId).toBe(a.activity.id);
  });
});
