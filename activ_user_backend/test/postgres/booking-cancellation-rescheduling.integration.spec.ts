import {
  BookingStatus,
  FinancialPolicyScope,
  FinancialPolicyType,
} from "@prisma/client";
import { randomUUID } from "node:crypto";
import { BookingService } from "../../src/booking/booking.service";
import { PrismaService } from "../../src/database/prisma.service";
import { PaymentsService } from "../../src/payments/payments.service";
import { AdminBookingsService } from "../../src/admin/admin-bookings.service";

const describePostgres = process.env.ACTIV_PG_TEST_MARKER
  ? describe
  : describe.skip;

describePostgres("booking cancellation and rescheduling on PostgreSQL", () => {
  let prisma: PrismaService;
  let bookingService: BookingService;

  beforeAll(async () => {
    const url = new URL(process.env.ACTIV_PG_TEST_URL ?? "");
    if (
      url.hostname !== "127.0.0.1" ||
      url.pathname !== `/${process.env.ACTIV_PG_EXPECTED_DATABASE ?? "activ_integration_test"}` ||
      !process.env.ACTIV_PG_TEST_MARKER
    ) {
      throw new Error("Isolated test database required");
    }
    prisma = new PrismaService({
      datasources: { db: { url: url.toString() } },
    });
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
      data: {
        sportCode: suffix,
        name: `Activity ${suffix}`,
        status: "PUBLISHED",
      },
    });
    await prisma.venueActivity.create({
      data: { venueId: venue.id, activityId: activity.id, status: "APPROVED" },
    });
    const facility = await prisma.facility.create({
      data: {
        venueId: venue.id,
        activityId: activity.id,
        name: "Court 1",
        capacity: 1,
      },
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
      data: {
        phoneE164: `+919${Date.now().toString().slice(-8)}${Math.floor(Math.random() * 10)}`,
      },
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
          schemaVersion: 2,
          subtotal: 100_000,
          discount: 0,
          fees: 5_000,
          tax: 0,
          total: 105_000,
          platformFeePaise: 5000,
          commissionPaise: 5000,
          partnerNetPaise: 95000,
          financial: {
            netSlotAmountPaise: 100_000,
            discountFunding: "NONE",
            customerPlatformFee: { amountPaise: 5_000 },
          },
        },
        allocations: {
          create: [
            {
              slotId: slots[0].id,
              inventoryQuantity: 1,
              unitPricePaise: BigInt(50_000),
              sortOrder: 0,
            },
            {
              slotId: slots[1].id,
              inventoryQuantity: 1,
              unitPricePaise: BigInt(50_000),
              sortOrder: 1,
            },
          ],
        },
      },
    });
    await prisma.payment.create({
      data: {
        bookingId: booking.id,
        provider: "demo",
        providerOrderId: `order-${suffix}`,
        providerPaymentId: `payment-${suffix}`,
        status: "CAPTURED",
        amountPaise: BigInt(105_000),
        capturedAt: new Date(),
      },
    });
    return { user, venue, facility, service, slots, booking, suffix };
  }

  it("releases every multi-slot allocation on full cancellation and is idempotent on duplicate cancel", async () => {
    const { user, slots, booking } = await setupFixture();
    const cancellationStartedAt = performance.now();
    const first = await bookingService.cancel(
      user.id,
      booking.id,
      `cancel-1-${randomUUID()}`,
      "Plans changed",
    );
    const cancellationCommittedMs = performance.now() - cancellationStartedAt;
    expect(first.booking?.status).toBe(BookingStatus.CANCELLED);

    const afterFirst = await prisma.slot.findMany({
      where: { id: { in: [slots[0].id, slots[1].id] } },
      orderBy: { startsAt: "asc" },
    });
    expect(afterFirst.map((s) => s.bookedQuantity)).toEqual([0, 0]);
    const wake = await prisma.$queryRaw<Array<{ next_run_at: Date }>>`
      SELECT next_run_at FROM financial_worker_jobs
      WHERE job_key = 'refund-processing'
    `;
    expect(wake[0]?.next_run_at.getTime()).toBeLessThanOrEqual(Date.now());

    const refundWorker = new PaymentsService(prisma, {
      get: jest.fn((_key: string, fallback?: unknown) => fallback),
    } as never);
    const refundStartedAt = performance.now();
    await refundWorker.processPendingRefunds();
    const refundClaimToCompletionMs = performance.now() - refundStartedAt;
    expect(
      await prisma.refund.findFirst({ where: { bookingId: booking.id } }),
    ).toMatchObject({ status: "PROCESSED", amountPaise: 100_000n });
    console.log(
      JSON.stringify({
        isolatedCancellationCommittedMs: Number(cancellationCommittedMs.toFixed(2)),
        isolatedDemoRefundClaimToCompletionMs: Number(
          refundClaimToCompletionMs.toFixed(2),
        ),
      }),
    );

    const second = await bookingService.cancel(
      user.id,
      booking.id,
      `cancel-2-${randomUUID()}`,
      "Duplicate",
    );
    expect(second.status).toBe(BookingStatus.CANCELLED);

    const afterSecond = await prisma.slot.findMany({
      where: { id: { in: [slots[0].id, slots[1].id] } },
      orderBy: { startsAt: "asc" },
    });
    expect(afterSecond.map((s) => s.bookedQuantity)).toEqual([0, 0]);
  });

  it("keeps a late cancellation cancelled with no refund and preserves the frozen financial state", async () => {
    const { user, slots, booking } = await setupFixture();
    const originalSnapshot = booking.financialSnapshot;
    await prisma.booking.update({
      where: { id: booking.id },
      data: { startsAt: new Date(Date.now() + 10 * 60_000) },
    });

    const result = await bookingService.cancel(
      user.id,
      booking.id,
      `late-${randomUUID()}`,
      "Plans changed",
    );
    expect(result.booking.status).toBe(BookingStatus.CANCELLED);
    expect(result.refund).toBeNull();
    expect(result.cancellation.refundableAmountPaise).toBe("0");
    expect(
      await prisma.refund.count({ where: { bookingId: booking.id } }),
    ).toBe(0);
    expect(
      await prisma.payment.findFirst({ where: { bookingId: booking.id } }),
    ).toMatchObject({ status: "CAPTURED", amountPaise: BigInt(105_000) });
    expect(
      await prisma.booking.findUniqueOrThrow({ where: { id: booking.id } }),
    ).toMatchObject({
      status: BookingStatus.CANCELLED,
      financialSnapshot: originalSnapshot,
    });
    expect(
      await prisma.slot.findMany({
        where: { id: { in: [slots[0].id, slots[1].id] } },
        orderBy: { startsAt: "asc" },
      }),
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ bookedQuantity: 0 }),
        expect.objectContaining({ bookedQuantity: 0 }),
      ]),
    );
  });

  it("routes an early fully discounted cancellation to a durable financial exception", async () => {
    const { user, booking } = await setupFixture();
    await prisma.booking.update({
      where: { id: booking.id },
      data: {
        subtotalPaise: 100_000n,
        discountPaise: 100_000n,
        totalPaise: 5_000n,
        financialSnapshot: {
          schemaVersion: 2,
          subtotal: 100_000,
          discount: 100_000,
          fees: 5_000,
          tax: 0,
          total: 5_000,
          financial: {
            netSlotAmountPaise: 0,
            discountFunding: "PLATFORM",
            customerPlatformFee: { amountPaise: 5_000 },
          },
        },
      },
    });
    await prisma.payment.updateMany({
      where: { bookingId: booking.id },
      data: { amountPaise: 5_000n },
    });

    const result = await bookingService.cancel(
      user.id,
      booking.id,
      `full-discount-${randomUUID()}`,
      "Plans changed",
    );
    expect(result.booking.status).toBe(BookingStatus.CANCELLED);
    expect(result.refund).toBeNull();
    expect(
      await prisma.financialException.findUnique({
        where: {
          exceptionKey: `early-full-discount-cancellation:${booking.id}`,
        },
      }),
    ).toMatchObject({ category: "FULL_DISCOUNT_CANCELLATION", status: "OPEN" });
  });

  it("gives customer and admin cancellation the same frozen refund result", async () => {
    const customerFixture = await setupFixture();
    const adminFixture = await setupFixture();
    const admin = new AdminBookingsService(prisma, bookingService);
    const customerResult = await bookingService.cancel(
      customerFixture.user.id,
      customerFixture.booking.id,
      `customer-${randomUUID()}`,
      "Customer cancellation",
    );
    const adminResult = await admin.cancel(
      adminFixture.booking.id,
      randomUUID(),
      "Admin cancellation",
    );
    expect(adminResult.refund.amountPaise).toBe(
      customerResult.refund.amountPaise,
    );
    expect(adminResult.cancellation).toEqual(customerResult.cancellation);
    const adminEvent = await prisma.bookingEvent.findFirst({
      where: { bookingId: adminFixture.booking.id, toStatus: "CANCELLED" },
      orderBy: { createdAt: "desc" },
    });
    expect(adminEvent).toMatchObject({
      actorId: expect.any(String),
      metadata: expect.objectContaining({ adminCancel: true }),
    });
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
    expect(persisted.allocations.map((a) => a.slotId)).toEqual([
      slots[2].id,
      slots[3].id,
    ]);
    expect(persisted.subtotalPaise).toBe(BigInt(100_000));
    expect(persisted.totalPaise).toBe(BigInt(105_000));
    expect(persisted.policyVersion).toBe("test-v1");
    expect(persisted.financialSnapshot).toEqual(
      expect.objectContaining({
        schemaVersion: 2,
        subtotal: 100_000,
        discount: 0,
        total: 105_000,
        platformFeePaise: 5000,
      }),
    );
  });

  it("preserves existing booking and inventory when dynamic rescheduling fails", async () => {
    const { user, service, slots, booking } = await setupFixture();
    await prisma.slot.update({
      where: { id: slots[3].id },
      data: { status: "BLOCKED" },
    });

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
    expect(persisted.allocations.map((a) => a.slotId)).toEqual([
      slots[0].id,
      slots[1].id,
    ]);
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
    await prisma.slot.update({
      where: { id: slots[0].id },
      data: { bookedQuantity: 1 },
    });
    await prisma.slot.update({
      where: { id: slots[2].id },
      data: { bookedQuantity: 0 },
    });

    const res = await bookingService.reschedule(
      user.id,
      legacyBooking.id,
      `legacy-resched-${randomUUID()}`,
      slots[2].id,
    );
    expect(res.rescheduleCount).toBe(1);

    const oldSlot = await prisma.slot.findUniqueOrThrow({
      where: { id: slots[0].id },
    });
    const newSlot = await prisma.slot.findUniqueOrThrow({
      where: { id: slots[2].id },
    });
    expect(oldSlot.bookedQuantity).toBe(0);
    expect(newSlot.bookedQuantity).toBe(1);
  });
});
