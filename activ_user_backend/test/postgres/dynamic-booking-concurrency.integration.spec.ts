import {
  FinancialPolicyScope,
  FinancialPolicyType,
} from "@prisma/client";
import { randomUUID } from "node:crypto";
import { BookingService } from "../../src/booking/booking.service";
import { PrismaService } from "../../src/database/prisma.service";

const describePostgres = process.env.ACTIV_PG_TEST_MARKER ? describe : describe.skip;

describePostgres("dynamic booking concurrency on PostgreSQL", () => {
  let prisma: PrismaService;
  let booking: BookingService;

  beforeAll(async () => {
    const url = new URL(process.env.ACTIV_PG_TEST_URL ?? "");
    if (url.hostname !== "127.0.0.1" ||
        url.pathname !== `/${process.env.ACTIV_PG_EXPECTED_DATABASE ?? "activ_integration_test"}` ||
        !process.env.ACTIV_PG_TEST_MARKER)
      throw new Error("Isolated test database required");
    prisma = new PrismaService({ datasources: { db: { url: url.toString() } } });
    await prisma.$connect();
    const policy = (policyType: FinancialPolicyType) => ({
      id: randomUUID(), policyType, scope: FinancialPolicyScope.GLOBAL,
      rateBps: 0, version: 1, effectiveFrom: new Date(0),
    });
    booking = new BookingService(prisma, undefined, {
      resolveForVenue: jest.fn().mockResolvedValue({
        partnerCommission: policy(FinancialPolicyType.PARTNER_COMMISSION),
        customerPlatformFee: policy(FinancialPolicyType.CUSTOMER_PLATFORM_FEE),
      }),
    } as never);
  });

  afterAll(async () => prisma?.$disconnect());

  async function fixture() {
    const suffix = randomUUID();
    const partner = await prisma.partner.create({
      data: { legalName: `Partner ${suffix}`, status: "ACTIVE" },
    });
    const venue = await prisma.venue.create({
      data: {
        partnerId: partner.id, name: `Venue ${suffix}`, cityCode: "TEST",
        latitude: 1, longitude: 1, status: "PUBLISHED", policyVersion: "test",
      },
    });
    const activity = await prisma.activity.create({
      data: { sportCode: suffix, name: `Activity ${suffix}`, status: "PUBLISHED" },
    });
    await prisma.venueActivity.create({
      data: { venueId: venue.id, activityId: activity.id, status: "APPROVED" },
    });
    const facility = await prisma.facility.create({
      data: { venueId: venue.id, activityId: activity.id, name: "Test Court", capacity: 1 },
    });
    const category = await prisma.partnerServiceCategory.create({
      data: { slug: suffix, name: `Category ${suffix}`, status: "APPROVED" },
    });
    const service = await prisma.partnerVenueService.create({
      data: {
        venueId: venue.id, facilityId: facility.id, serviceCategoryId: category.id,
        title: "Test Court", status: "APPROVED", isActive: true,
        bookingConfigEnabled: true, bookingConfigVersion: 1,
        chargeModel: "FLAT", bookingMode: "EXCLUSIVE_RESOURCE",
        pricingBasis: "SLOT", inventoryType: "RESOURCE",
        resourceType: "Court", resourceLabelSingular: "Court",
        resourceLabelPlural: "Courts", resourceCount: 1,
        minParticipants: 1, maxParticipants: 4, maxParticipantsPerResource: 4,
        minResourceQuantity: 1, maxResourceQuantity: 1,
        baseSlotMinutes: 60, minDurationMinutes: 60, maxDurationMinutes: 120,
        durationIncrementMinutes: 60, billingIntervalMinutes: 60,
      },
    });
    const start = new Date(Date.now() + 86_400_000);
    start.setUTCMinutes(0, 0, 0);
    const slots = await Promise.all([0, 1].map((index) => prisma.slot.create({
      data: {
        facilityId: facility.id,
        startsAt: new Date(start.getTime() + index * 3_600_000),
        endsAt: new Date(start.getTime() + (index + 1) * 3_600_000),
        capacity: 1, pricePaise: BigInt(50_000 + index * 20_000),
      },
    })));
    const users = await Promise.all([0, 1].map((index) => prisma.user.create({
      data: { phoneE164: `+919${Date.now().toString().slice(-7)}${index}` },
    })));
    return { partner, venue, facility, service, slots, users };
  }

  const request = (data: Awaited<ReturnType<typeof fixture>>, userIndex = 0) =>
    booking.createDynamicAttempt(data.users[userIndex].id, randomUUID(), {
      serviceId: data.service.id, startSlotId: data.slots[0].id,
      durationMinutes: 120, participantCount: 2, resourceQuantity: 1,
      configVersion: 1,
    });

  it("allows only one overlapping multi-slot hold", async () => {
    const data = await fixture();
    const results = await Promise.allSettled([request(data), request(data, 1)]);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((result) => result.status === "rejected")).toHaveLength(1);
    expect(await prisma.bookingAttemptAllocation.count({
      where: { slotId: { in: data.slots.map((slot) => slot.id) } },
    })).toBe(2);
  });

  it("rejects a gap without creating a partial hold", async () => {
    const data = await fixture();
    await prisma.slot.update({ where: { id: data.slots[1].id }, data: { status: "BLOCKED" } });
    await expect(request(data)).rejects.toThrow("continuous interval");
    expect(await prisma.bookingAttempt.count({
      where: { slotId: { in: data.slots.map((slot) => slot.id) } },
    })).toBe(0);
  });

  it("counts overlapping walk-ins against every requested interval", async () => {
    const data = await fixture();
    await prisma.partnerWalkInReservation.create({
      data: {
        bookingReference: `WI-TEST-${randomUUID()}`,
        partnerId: data.partner.id, venueId: data.venue.id,
        facilityId: data.facility.id, venueServiceId: data.service.id,
        resourceQuantity: 1, startsAt: new Date("2000-01-01T00:00:00Z"),
        endsAt: new Date("2100-01-01T00:00:00Z"), status: "RESERVED",
      },
    });
    expect(await prisma.partnerWalkInReservation.findMany({
      where: {
        facilityId: data.facility.id, status: "RESERVED",
        startsAt: { lt: data.slots[1].endsAt },
        endsAt: { gt: data.slots[0].startsAt },
      },
      select: { resourceQuantity: true },
    })).toEqual([{ resourceQuantity: 1 }]);
    await expect(request(data)).rejects.toThrow("no longer available");
    expect(await prisma.bookingAttempt.count({
      where: { slotId: { in: data.slots.map((slot) => slot.id) } },
    })).toBe(0);
  });
});
