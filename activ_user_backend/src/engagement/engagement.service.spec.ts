import { EngagementService } from "./engagement.service";

describe("EngagementService live venue visibility", () => {
  it("returns only live venues from the saved venue list", async () => {
    const prisma: any = {
      savedVenue: { findMany: jest.fn().mockResolvedValue([]) },
    };
    const service = new EngagementService(prisma);

    await service.getSavedVenues("user-id");

    expect(prisma.savedVenue.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          userId: "user-id",
          venue: { status: "PUBLISHED", bookingAccept: true },
        },
      }),
    );
  });

  it("does not allow a non-live published venue to be saved", async () => {
    const prisma: any = {
      venue: { findFirst: jest.fn().mockResolvedValue(null) },
      savedVenue: { upsert: jest.fn() },
    };
    const service = new EngagementService(prisma);

    await expect(service.saveVenue("user-id", "venue-id")).rejects.toThrow(
      "Venue not found",
    );
    expect(prisma.venue.findFirst).toHaveBeenCalledWith({
      where: {
        id: "venue-id",
        status: "PUBLISHED",
        bookingAccept: true,
      },
      select: { id: true },
    });
    expect(prisma.savedVenue.upsert).not.toHaveBeenCalled();
  });
});
