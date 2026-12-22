import { AdminVenuesService } from "./admin-venues.service";

describe("AdminVenuesService.list", () => {
  const venue = {
    findMany: jest.fn().mockResolvedValue([]),
    count: jest.fn().mockResolvedValue(0),
  };
  const service = new AdminVenuesService({ venue } as never, {} as never);

  it("filters ratings venues and pagination by live activity visibility", async () => {
    await service.list({ scope: "live", page: 2, limit: 15 });
    const where = {
      status: "PUBLISHED",
      bookingAccept: true,
      activities: {
        some: { status: "APPROVED", activity: { status: "PUBLISHED" } },
      },
    };
    expect(venue.findMany).toHaveBeenLastCalledWith(
      expect.objectContaining({ where, skip: 15, take: 15 }),
    );
    expect(venue.count).toHaveBeenLastCalledWith({ where });
  });

  it("keeps the general admin list unrestricted", async () => {
    await service.list({});
    expect(venue.findMany).toHaveBeenLastCalledWith(
      expect.objectContaining({ where: {} }),
    );
    expect(venue.count).toHaveBeenLastCalledWith({ where: {} });
  });
});
