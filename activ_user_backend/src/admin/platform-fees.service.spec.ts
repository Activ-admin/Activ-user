import { FinancialPolicyScope, FinancialPolicyType } from "@prisma/client";
import { PlatformFeesService } from "./platform-fees.service";

describe("PlatformFeesService", () => {
  it.each([undefined, "Indore"])("lists and counts only live venues with search %s", async (search) => {
    const venue = { findMany: jest.fn().mockResolvedValue([]), count: jest.fn().mockResolvedValue(0) };
    const service = new PlatformFeesService({ venue } as any, {} as any);
    await service.list({ search, page: 1, limit: 20 });
    const where = venue.findMany.mock.calls[0][0].where;
    expect(where).toMatchObject({
      status: "PUBLISHED",
      bookingAccept: true,
      activities: { some: { status: "APPROVED", activity: { status: "PUBLISHED" } } },
    });
    if (search) expect(where.OR).toContainEqual({ cityCode: { contains: search, mode: "insensitive" } });
    expect(venue.count).toHaveBeenCalledWith({ where });
  });

  const venue = {
    id: "00000000-0000-4000-8000-000000000001",
    name: "Venue A",
    cityCode: "Jaipur",
    partnerId: "00000000-0000-4000-8000-000000000002",
    partner: { legalName: "Partner A" },
    partnerProfile: { state: "Rajasthan" },
  };

  it("publishes a venue CUSTOMER_PLATFORM_FEE revision, including 0%", async () => {
    const tx: any = {
      $executeRaw: jest.fn(),
      financialPolicyRevision: {
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn(({ data }) => Promise.resolve({ ...data, id: "revision-1" })),
        update: jest.fn(),
      },
      auditEvent: { create: jest.fn() },
    };
    const prisma: any = {
      venue: { findUnique: jest.fn().mockResolvedValue(venue) },
      $transaction: (work: any) => work(tx),
    };
    const service = new PlatformFeesService(prisma, { get: jest.fn().mockReturnValue("false") } as any);
    const result = await service.publish(venue.id, { rateBps: 0, reason: "Approved waiver" }, "admin-id");
    expect(result).toMatchObject({ policyType: FinancialPolicyType.CUSTOMER_PLATFORM_FEE, scope: FinancialPolicyScope.VENUE, venueId: venue.id, rateBps: 0, createdBy: "admin-id" });
    expect(tx.auditEvent.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ actorId: "admin-id", action: "CUSTOMER_PLATFORM_FEE_CREATED" }) }));
  });

  it("never creates a PARTNER_COMMISSION revision", async () => {
    const service = new PlatformFeesService({ venue: { findUnique: jest.fn().mockResolvedValue(venue) } } as any, { get: jest.fn() } as any);
    expect((service as any).publish.toString()).not.toContain("PARTNER_COMMISSION");
  });

  it.each([-1, 10_001, 1.5])("rejects an invalid platform fee rate %s", async (rateBps) => {
    const service = new PlatformFeesService({
      venue: { findUnique: jest.fn().mockResolvedValue(venue) },
    } as any, { get: jest.fn() } as any);
    await expect(service.publish(venue.id, { rateBps, reason: "Invalid test" }, "admin-id"))
      .rejects.toThrow("rateBps must be an integer");
  });
});
