import { BookingService } from "./booking.service";

describe("BookingService", () => {
  it("releases only an owned unpaid held attempt and keeps the audit row", async () => {
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([]),
      bookingAttempt: {
        findFirst: jest.fn().mockResolvedValue({
          id: "attempt",
          slotId: "slot",
          status: "HELD",
          expiresAt: new Date(Date.now() + 60_000),
          booking: null,
        }),
        update: jest.fn().mockResolvedValue({}),
      },
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (client: typeof tx) => unknown) =>
        callback(tx),
      ),
    };

    const result = await new BookingService(prisma as never).releaseAttempt(
      "user",
      "attempt",
    );

    expect(result).toEqual({
      attemptId: "attempt",
      status: "RELEASED",
      released: true,
    });
    expect(tx.bookingAttempt.update).toHaveBeenCalledWith({
      where: { id: "attempt" },
      data: { status: "RELEASED" },
    });
  });

  it("protects an attempt once payment processing has started", async () => {
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([]),
      bookingAttempt: {
        findFirst: jest.fn().mockResolvedValue({
          id: "attempt",
          slotId: "slot",
          status: "PAYMENT_PROCESSING",
          expiresAt: new Date(Date.now() + 60_000),
          booking: { id: "booking", payments: [{ id: "payment" }] },
        }),
        update: jest.fn(),
      },
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (client: typeof tx) => unknown) =>
        callback(tx),
      ),
    };

    await expect(
      new BookingService(prisma as never).releaseAttempt("user", "attempt"),
    ).rejects.toThrow("already being processed");
    expect(tx.bookingAttempt.update).not.toHaveBeenCalled();
  });

  it("queries availability only for a published live venue", async () => {
    const prisma = {
      slot: { findMany: jest.fn().mockResolvedValue([]) },
      bookingAttempt: { groupBy: jest.fn().mockResolvedValue([]) },
      partnerWalkInReservation: { findMany: jest.fn().mockResolvedValue([]) },
    };
    const service = new BookingService(prisma as never);

    await service.getVenueAvailability("venue", "2030-01-01");

    expect(prisma.slot.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          facility: {
            venueId: "venue",
            venue: { status: "PUBLISHED", bookingAccept: true },
            partnerServices: {
              some: { status: "APPROVED", isActive: true },
            },
            activity: {
              status: "PUBLISHED",
              venueActivities: {
                some: { venueId: "venue", status: "APPROVED" },
              },
            },
          },
        }),
      }),
    );
  });

  it("returns the stored booking reference through the publicCode compatibility field", async () => {
    const prisma = {
      booking: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "622d9496-b767-4b41-b4d3-afaefa975a8d",
            publicCode: "ACT-261024-0003",
            status: "CONFIRMED",
            rescheduleCount: 0,
            startsAt: new Date("2026-10-24T04:30:00.000Z"),
            totalPaise: BigInt(200000),
            slot: {
              startsAt: new Date("2026-10-24T04:30:00.000Z"),
              endsAt: new Date("2026-10-24T05:30:00.000Z"),
              facility: {
                name: "Badminton",
                venue: { id: "venue", name: "The Hunt", cityCode: "AJM" },
              },
            },
          },
        ]),
        count: jest.fn().mockResolvedValue(1),
      },
    };
    const service = new BookingService(prisma as never);
    const result = await service.getBookings("user");
    expect(result.items[0].publicCode).toBe("ACT-261024-0003");
  });

  it("returns one complete multi-slot booking ticket with the frozen financial totals", async () => {
    const firstStart = new Date("2030-01-01T04:30:00.000Z");
    const firstEnd = new Date("2030-01-01T05:30:00.000Z");
    const finalEnd = new Date("2030-01-01T06:30:00.000Z");
    const booking = {
      id: "booking",
      publicCode: "ACT-300101-0001",
      userId: "user",
      startsAt: firstStart,
      participantCount: 4,
      resourceQuantity: 2,
      durationMinutes: 120,
      subtotalPaise: 20_000n,
      discountPaise: 1_000n,
      totalPaise: 20_900n,
      financialSnapshot: {
        schemaVersion: 2,
        subtotal: 20_000,
        discount: 1_000,
        fees: 1_900,
        total: 20_900,
        currency: "INR",
      },
      slot: {
        startsAt: firstStart,
        endsAt: firstEnd,
        facility: {
          name: "Court",
          activity: { name: "Badminton" },
          venue: { name: "ACTIV Arena" },
        },
      },
      allocations: [
        { sortOrder: 0, inventoryQuantity: 2, unitPricePaise: 10_000n, slot: { startsAt: firstStart, endsAt: firstEnd } },
        { sortOrder: 1, inventoryQuantity: 2, unitPricePaise: 10_000n, slot: { startsAt: firstEnd, endsAt: finalEnd } },
      ],
      payments: [{ status: "CAPTURED", amountPaise: 20_900n }],
      events: [],
      refunds: [],
      attempt: { quantity: 2 },
    };
    const prisma = { booking: { findFirst: jest.fn().mockResolvedValue(booking) } };
    const result = await new BookingService(prisma as never).getBooking("user", "booking") as any;

    expect(result.publicCode).toBe("ACT-300101-0001");
    expect(result.slot.facility.venue.name).toBe("ACTIV Arena");
    expect(result.slot.facility.activity.name).toBe("Badminton");
    expect(result.startsAt).toBe(firstStart.toISOString());
    expect(result.allocations.at(-1).slot.endsAt).toBe(finalEnd.toISOString());
    expect(result.durationMinutes).toBe(120);
    expect(result.participantCount).toBe(4);
    expect(result.resourceQuantity).toBe(2);
    expect(result.financialSnapshot).toEqual(expect.objectContaining({ subtotal: 20_000, discount: 1_000, fees: 1_900, total: 20_900 }));
    expect(result.payments).toHaveLength(1);
  });

  it("subtracts bookings, holds, and walk-ins from court availability", async () => {
    const prisma = {
      slot: {
        findUnique: jest.fn().mockResolvedValue({
          id: "slot",
          facilityId: "facility",
          capacity: 20,
          bookedQuantity: 1,
          startsAt: new Date(Date.now() + 60_000),
          endsAt: new Date(Date.now() + 3_600_000),
          status: "AVAILABLE",
          pricePaise: BigInt(10000),
          facility: {
            venueId: "venue",
            venue: { status: "PUBLISHED", bookingAccept: true },
            partnerServices: [{ id: "service" }],
            activity: {
              status: "PUBLISHED",
              venueActivities: [{ venueId: "venue" }],
            },
          },
        }),
      },
      bookingAttempt: {
        aggregate: jest.fn().mockResolvedValue({ _sum: { quantity: 1 } }),
      },
      partnerVenueService: {
        findMany: jest.fn().mockResolvedValue([
          {
            facilityId: "facility",
            onboardingData: { numberOfCourt: 4 },
            answers: [],
          },
        ]),
      },
      partnerWalkInReservation: {
        findMany: jest.fn().mockResolvedValue([{ id: "walk-in" }]),
      },
    };
    const service = new BookingService(prisma as never);
    const result = await service.getAvailability("slot");
    expect(result.availableQuantity).toBe(1);
    expect(result.pricePaise).toBe("10000");
  });

  it("rejects a stale slot whose activity is no longer live at the venue", async () => {
    const prisma = {
      slot: {
        findUnique: jest.fn().mockResolvedValue({
          id: "stale-slot",
          facilityId: "facility",
          capacity: 1,
          bookedQuantity: 0,
          startsAt: new Date(Date.now() + 60_000),
          endsAt: new Date(Date.now() + 3_600_000),
          status: "AVAILABLE",
          pricePaise: 10_000n,
          facility: {
            venueId: "venue",
            venue: { status: "PUBLISHED", bookingAccept: true },
            partnerServices: [],
            activity: { status: "PUBLISHED", venueActivities: [] },
          },
        }),
      },
      bookingAttempt: { aggregate: jest.fn() },
    };
    const service = new BookingService(prisma as never);

    await expect(service.getAvailability("stale-slot")).rejects.toThrow(
      "Slot is not bookable",
    );
    expect(prisma.bookingAttempt.aggregate).not.toHaveBeenCalled();
  });

  it("keeps participant count separate from the one-court booking quantity", async () => {
    const service = new BookingService({} as never);
    await expect(
      service.createAttempt("user", "request", "slot", 2),
    ).rejects.toThrow("Exactly one court can be booked per attempt");
  });

  it("resolves financial policies from the venue city code, not the partner display city", async () => {
    const resolveForVenue = jest.fn().mockResolvedValue({
      partnerCommission: {
        id: "commission-venue-city",
        policyType: "PARTNER_COMMISSION",
        scope: "CITY",
        rateBps: 500,
        version: 1,
        effectiveFrom: new Date("2026-01-01T00:00:00Z"),
      },
      customerPlatformFee: {
        id: "fee-venue-city",
        policyType: "CUSTOMER_PLATFORM_FEE",
        scope: "CITY",
        rateBps: 250,
        version: 1,
        effectiveFrom: new Date("2026-01-01T00:00:00Z"),
      },
    });
    const created = {
      id: "attempt",
      userId: "user",
      slotId: "slot",
      quantity: 1,
      status: "HELD",
      expiresAt: new Date(Date.now() + 60_000),
      quoteSnapshot: {},
      idempotencyKey: "attempt-key",
    };
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([]),
      bookingAttempt: {
        findUnique: jest.fn().mockResolvedValue(null),
        aggregate: jest.fn().mockResolvedValue({ _sum: { quantity: 0 } }),
        create: jest.fn().mockResolvedValue(created),
      },
      slot: {
        findUnique: jest.fn().mockResolvedValue({
          id: "slot",
          status: "AVAILABLE",
          startsAt: new Date(Date.now() + 60_000),
          endsAt: new Date(Date.now() + 3_660_000),
          facilityId: "facility",
          pricePaise: 10_000n,
          bookedQuantity: 0,
          facility: {
            id: "facility",
            activityId: "activity",
            venueId: "venue",
            onboardingData: { numberOfCourt: 1 },
            partnerServices: [{ id: "service" }],
            venue: {
              id: "venue",
              partnerId: "partner",
              cityCode: "venue-city-code",
              status: "PUBLISHED",
              bookingAccept: true,
              partnerProfile: {
                city: "Partner Display City",
                state: "Venue State",
              },
            },
            activity: {
              status: "PUBLISHED",
              venueActivities: [{ venueId: "venue" }],
            },
          },
        }),
      },
      partnerVenueService: {
        findFirst: jest.fn().mockResolvedValue({
          onboardingData: { numberOfCourt: 1 },
          answers: [],
        }),
      },
      partnerWalkInReservation: { count: jest.fn().mockResolvedValue(0) },
    };
    const prisma = { $transaction: jest.fn((callback) => callback(tx)) };
    const service = new BookingService(prisma as never) as any;
    service.financialPolicies = { resolveForVenue };

    await service.createAttempt("user", "attempt-key", "slot", 1);

    expect(resolveForVenue).toHaveBeenCalledWith(tx, "venue", "partner", {
      countryCode: "IN",
      stateCode: "Venue State",
      cityCode: "venue-city-code",
    }, "activity");
    expect(tx.bookingAttempt.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          quoteSnapshot: expect.objectContaining({
            financial: expect.objectContaining({
              partnerCommission: expect.objectContaining({ rateBps: 500 }),
              customerPlatformFee: expect.objectContaining({ rateBps: 250 }),
            }),
          }),
        }),
      }),
    );
  });
});
