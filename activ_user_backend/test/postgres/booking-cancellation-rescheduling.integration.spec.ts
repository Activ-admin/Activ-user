import {
  BookingStatus,
  FinancialPolicyScope,
  FinancialPolicyType,
} from "@prisma/client";
import { randomUUID } from "node:crypto";
import { BookingService } from "../../src/booking/booking.service";
import { PrismaService } from "../../src/database/prisma.service";

const describePostgres = process.env.ACTIV_PG_TEST_MARKER ? describe : describe.skip;

describePostgres("booking cancellation and rescheduling on PostgreSQL", () => {
  let prisma: PrismaService;
  let bookingService: BookingService;

  beforeAll(async () => {
    const url = new URL(process.env.ACTIV_PG_TEST_URL ?? "");
    if (
      url.hostname !== "127.0.0.1" ||
      url.pathname !== "/activ_integration_test" ||
      !process.env.ACTIV_PG_TEST_MARKER
    ) {
      throw new Error("Isolated test database required");
    }
    prisma = new PrismaService({ datasources: { db: { url: url.toString() } } });
    await prisma.$connect();
    const policy = (policyType: FinancialPolicyType) => ({
      id: randomUUID(),
      policyType,
      scope: FinancialPolicyScope.GLOBAL,
      rateBps: 500,
      version: 1,
      effectiveFrom: new Date(0),
    });
    bookingService = new BookingService(prisma, undefined, {
      resolveForVenue: jest.fn().mockResolvedValue({
        partnerCommission: policy(FinancialPolicyType.PARTNER_COMMISSION),
        customerPlatformFee: policy(FinancialPolicyType.CUSTOMER_PLATFORM_FEE),
      }),
    } as never);
  });

  afterAll(async () => prisma?.$disconnect());

  async function setupFixture() {
    const suffix = randomUUID();
    const partner = await prisma.partner.create({
      data: { legalName: `Partner ${suffix}`, status: "ACTIVE" },
    });
    const venue = await prisma.venue.create({
      data: {
        partnerId: partner.id,
        name: `Venue ${suffix}`,
        cityCode: "TEST",
        latitude: 1,
        longitude: 1,
        status: "PUBLISHED",
        policyVersion: "test",
      },
    });
    const activity = await prisma.activity.create({
      data: { sportCode: suffix, name: `Activity ${suffix}`, status: "PUBLISHED" },
    });
    await prisma.venueActivity.create({
      data: { venueId: venue.id, activityId: activity.id, status: "APPROVED" },
    });
    const facility = await prisma.facility.create({
      data: { venueId: venue.id, activityId: activity.id, name: "Court 1", capacity: 1 },
    });
    const category = await prisma.partnerServiceCategory.create({
      data: { slug: suffix, name: `Category ${suffix}`, status: "APPROVED" },
    });
    const service = await prisma.partnerVenueService.create({
      data: {
        venueId: venue.id,
        facilityId: facility.id,
        serviceCategoryId: category.id,
        title: "Court 1",
        status: "APPROVED",
        isActive: true,
        bookingConfigEnabled: true,
        bookingConfigVersion: 1,
        chargeModel: "FLAT",
        bookingMode: "EXCLUSIVE_RESOURCE",
        pricingBasis: "SLOT",
        inventoryType: "RESOURCE",
        resourceType: "Court",
        resourceLabelSingular: "Court",
        resourceLabelPlural: "Courts",
        resourceCount: 1,
        minParticipants: 1,
        maxParticipants: 4,
        maxParticipantsPerResource: 4,
        minResourceQuantity: 1,
        maxResourceQuantity: 1,
        baseSlotMinutes: 60,
        minDurationMinutes: 60,
        maxDurationMinutes: 120,
        durationIncrementMinutes: 60,
        billingIntervalMinutes: 60,
      },
    });
    const start = new Date(Date.now() + 2 * 86_400_000);
    start.setUTCMinutes(0, 0, 0);
    const slots = await Promise.all(
      [0, 1, 2, 3].map((index) =>
        prisma.slot.create({
          data: {
            facilityId: facility.id,
            startsAt: new Date(start.getTime() + index * 3_600_000),
            endsAt: new Date(start.getTime() + (index + 1) * 3_600_000),
            capacity: 1,
            bookedQuantity: index < 2 ? 1 : 0,
            pricePaise: BigInt(50_000),
          },
        }),
      ),
    );
    const user = await prisma.user.create({
      data: { phoneE164: `+919${Date.now().toString().slice(-8)}${Math.floor(Math.random() * 10)}` },
    });
    const booking = await prisma.booking.create({
      data: {
        userId: user.id,
        slotId: slots[0].id,
        publicCode: `ACT-${suffix.slice(0, 8).toUpperCase()}`,
        legacyPublicCode: `LEG-DYN-${suffix.slice(0, 8).toUpperCase()}`,
        policyVersion: "test-v1",
        status: BookingStatus.CONFIRMED,
        startsAt: slots[0].startsAt,
        durationMinutes: 120,
        participantCount: 2,
        resourceQuantity: 1,
        occurrenceQuantity: 1,
        bookingConfigVersion: 1,
        chargeModelSnapshot: "FLAT",
        pricingBasisSnapshot: "SLOT",
        subtotalPaise: BigInt(100_000),
        discountPaise: BigInt(0),
        totalPaise: BigInt(105_000),
        financialSnapshot: {
          platformFeePaise: 5000,
          commissionPaise: 5000,
          partnerNetPaise: 95000,
        },
        allocations: {
          create: [
            { slotId: slots[0].id, inventoryQuantity: 1, unitPricePaise: BigInt(50_000), sortOrder: 0 },
            { slotId: slots[1].id, inventoryQuantity: 1, unitPricePaise: BigInt(50_000), sortOrder: 1 },
          ],
        },
      },
    });
    return { user, venue, facility, service, slots, booking, suffix };
  }

  it("releases every multi-slot allocation on full cancellation and is idempotent on duplicate cancel", async () => {
    const { user, slots, booking } = await setupFixture();
    const first = await bookingService.cancel(user.id, booking.id, `cancel-1-${randomUUID()}`, "Plans changed");
    expect(first.booking?.status).toBe(BookingStatus.CANCELLED);

    const afterFirst = await prisma.slot.findMany({
      where: { id: { in: [slots[0].id, slots[1].id] } },
      orderBy: { startsAt: "asc" },
    });
    expect(afterFirst.map((s) => s.bookedQuantity)).toEqual([0, 0]);

    const second = await bookingService.cancel(user.id, booking.id, `cancel-2-${randomUUID()}`, "Duplicate");
    expect(second.status).toBe(BookingStatus.CANCELLED);

    const afterSecond = await prisma.slot.findMany({
      where: { id: { in: [slots[0].id, slots[1].id] } },
      orderBy: { startsAt: "asc" },
    });
    expect(afterSecond.map((s) => s.bookedQuantity)).toEqual([0, 0]);
  });

  it("atomically reschedules dynamic booking and preserves frozen financial snapshot", async () => {
    const { user, service, slots, booking } = await setupFixture();
    const rescheduled = await bookingService.rescheduleDynamic(
      user.id,
      booking.id,
      `resched-1-${randomUUID()}`,
      { serviceId: service.id, startSlotId: slots[2].id, configVersion: 1 },
    );
    expect(rescheduled.rescheduleCount).toBe(1);
    expect(rescheduled.totalPaise).toBe("105000");

    const updatedSlots = await prisma.slot.findMany({
      where: { id: { in: slots.map((s) => s.id) } },
      orderBy: { startsAt: "asc" },
    });
    expect(updatedSlots.map((s) => s.bookedQuantity)).toEqual([0, 0, 1, 1]);

    const persisted = await prisma.booking.findUniqueOrThrow({
      where: { id: booking.id },
      include: { allocations: { orderBy: { sortOrder: "asc" } } },
    });
    expect(persisted.slotId).toBe(slots[2].id);
    expect(persisted.allocations.map((a) => a.slotId)).toEqual([slots[2].id, slots[3].id]);
    expect(persisted.subtotalPaise).toBe(BigInt(100_000));
    expect(persisted.totalPaise).toBe(BigInt(105_000));
    expect(persisted.policyVersion).toBe("test-v1");
    expect(persisted.financialSnapshot).toEqual({
      platformFeePaise: 5000,
      commissionPaise: 5000,
      partnerNetPaise: 95000,
    });
  });

  it("preserves existing booking and inventory when dynamic rescheduling fails", async () => {
    const { user, service, slots, booking } = await setupFixture();
    await prisma.slot.update({ where: { id: slots[3].id }, data: { status: "BLOCKED" } });

    await expect(
      bookingService.rescheduleDynamic(
        user.id,
        booking.id,
        `resched-fail-${randomUUID()}`,
        { serviceId: service.id, startSlotId: slots[2].id, configVersion: 1 },
      ),
    ).rejects.toThrow("continuous replacement interval");

    const persisted = await prisma.booking.findUniqueOrThrow({
      where: { id: booking.id },
      include: { allocations: { orderBy: { sortOrder: "asc" } } },
    });
    expect(persisted.slotId).toBe(slots[0].id);
    expect(persisted.rescheduleCount).toBe(0);
    expect(persisted.allocations.map((a) => a.slotId)).toEqual([slots[0].id, slots[1].id]);
    const slotCounts = await prisma.slot.findMany({
      where: { id: { in: slots.map((s) => s.id) } },
      orderBy: { startsAt: "asc" },
    });
    expect(slotCounts.map((s) => s.bookedQuantity)).toEqual([1, 1, 0, 0]);
  });

  it("supports historical single-slot rescheduling compatibility", async () => {
    const { user, slots, suffix } = await setupFixture();
    const legacyBooking = await prisma.booking.create({
      data: {
        userId: user.id,
        slotId: slots[0].id,
        publicCode: `LEG-${suffix.slice(0, 8).toUpperCase()}`,
        legacyPublicCode: `LEG-OLD-${suffix.slice(0, 8).toUpperCase()}`,
        policyVersion: "legacy-v1",
        status: BookingStatus.CONFIRMED,
        startsAt: slots[0].startsAt,
        subtotalPaise: BigInt(50_000),
        discountPaise: BigInt(0),
        totalPaise: BigInt(52_500),
        financialSnapshot: { platformFeePaise: 2500 },
      },
    });
    await prisma.slot.update({ where: { id: slots[0].id }, data: { bookedQuantity: 1 } });
    await prisma.slot.update({ where: { id: slots[2].id }, data: { bookedQuantity: 0 } });

    const res = await bookingService.reschedule(
      user.id,
      legacyBooking.id,
      `legacy-resched-${randomUUID()}`,
      slots[2].id,
    );
    expect(res.rescheduleCount).toBe(1);

    const oldSlot = await prisma.slot.findUniqueOrThrow({ where: { id: slots[0].id } });
    const newSlot = await prisma.slot.findUniqueOrThrow({ where: { id: slots[2].id } });
    expect(oldSlot.bookedQuantity).toBe(0);
    expect(newSlot.bookedQuantity).toBe(1);
  });
});
