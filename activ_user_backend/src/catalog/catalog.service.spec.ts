import { NotFoundException } from "@nestjs/common";
import { CatalogService } from "./catalog.service";

describe("CatalogService live venue visibility", () => {
  const setup = () => {
    const prisma: any = {
      venue: {
        findMany: jest.fn().mockResolvedValue([]),
        count: jest.fn().mockResolvedValue(0),
        findFirst: jest.fn().mockResolvedValue(null),
      },
      partnerVenueImage: { findMany: jest.fn().mockResolvedValue([]) },
      slot: {
        fields: { capacity: "capacity" },
        findMany: jest.fn().mockResolvedValue([]),
      },
      $queryRaw: jest.fn().mockResolvedValue([]),
      $transaction: jest.fn(async (operations: Promise<unknown>[]) =>
        Promise.all(operations),
      ),
    };
    const media: any = { activityIconUrl: jest.fn().mockReturnValue("") };
    return { prisma, service: new CatalogService(prisma, media) };
  };

  it("lists only published venues made live by an admin", async () => {
    const { prisma, service } = setup();
    await service.getVenues({ page: 1, limit: 20 });

    expect(prisma.venue.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          status: "PUBLISHED",
          bookingAccept: true,
        }),
      }),
    );
    expect(prisma.venue.count).toHaveBeenCalledWith({
      where: expect.objectContaining({
        status: "PUBLISHED",
        bookingAccept: true,
      }),
    });
  });

  it("uses only live venues for nearby activities and operating cities", async () => {
    const { prisma, service } = setup();

    await service.getNearbyActivities({ limit: 20 });
    expect(prisma.venue.findMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          status: "PUBLISHED",
          bookingAccept: true,
        }),
      }),
    );

    await service.getOperatingCities();
    expect(prisma.venue.findMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: { status: "PUBLISHED", bookingAccept: true },
      }),
    );
  });

  it("does not expose a published venue detail before it is live", async () => {
    const { prisma, service } = setup();

    await expect(service.getVenue("venue-id")).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(prisma.venue.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: "venue-id",
          status: "PUBLISHED",
          bookingAccept: true,
        },
      }),
    );
  });
});
