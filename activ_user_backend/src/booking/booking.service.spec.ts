import { BookingService } from "./booking.service";

describe("BookingService", () => {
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
    });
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
