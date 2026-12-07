import { BookingService } from "./booking.service";

describe("BookingService", () => {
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

  it("keeps participant count separate from the one-court booking quantity", async () => {
    const service = new BookingService({} as never);
    await expect(
      service.createAttempt("user", "request", "slot", 2),
    ).rejects.toThrow("Exactly one court can be booked per attempt");
  });
});
