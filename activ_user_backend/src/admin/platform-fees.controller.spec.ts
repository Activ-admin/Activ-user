import "reflect-metadata";
import { PlatformFeesController } from "./platform-fees.controller";

describe("PlatformFeesController ownership", () => {
  it("is restricted to ADMIN and delegates venue operations", async () => {
    const roles = Reflect.getMetadata("roles", PlatformFeesController);
    expect(roles).toEqual(["ADMIN"]);

    const fees = {
      list: jest.fn().mockResolvedValue({ items: [] }),
      history: jest.fn().mockResolvedValue([]),
      preview: jest.fn().mockResolvedValue({}),
      publish: jest.fn().mockResolvedValue({}),
      reset: jest.fn().mockResolvedValue({}),
    };
    const controller = new PlatformFeesController(fees as any);
    const venueId = "00000000-0000-4000-8000-000000000001";
    const user = { id: "00000000-0000-4000-8000-000000000002" } as any;

    await controller.list({ search: "ARENA-1" } as any);
    await controller.history(venueId);
    await controller.preview(venueId);
    await controller.publish(venueId, { rateBps: 0, reason: "Approved waiver" } as any, user);
    await controller.reset(venueId, { mode: "current", reason: "Remove override" } as any, user);

    expect(fees.list).toHaveBeenCalledWith({ search: "ARENA-1" });
    expect(fees.history).toHaveBeenCalledWith(venueId);
    expect(fees.preview).toHaveBeenCalledWith(venueId);
    expect(fees.publish).toHaveBeenCalledWith(venueId, { rateBps: 0, reason: "Approved waiver" }, user.id);
    expect(fees.reset).toHaveBeenCalledWith(venueId, { mode: "current", reason: "Remove override" }, user.id);
  });
});
