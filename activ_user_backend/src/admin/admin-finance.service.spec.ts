import { AdminFinanceService } from "./admin-finance.service";

describe("AdminFinanceService", () => {
  it("reports payout-attempt states separately from settlement batches", async () => {
    const queryRaw = jest
      .fn()
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        { pending: 0n, failed: 0n, stale: 0n, retries: 0n },
      ])
      .mockResolvedValueOnce([
        { pending_events: 0n, failed_events: 0n, ineligible_entries: 0n },
      ])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ status: "UNKNOWN", provider: "UNKNOWN", count: 2n }])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ closed_at: null }])
      .mockResolvedValueOnce([{ amount_paise: 0n }]);
    const service = new AdminFinanceService({ $queryRaw: queryRaw } as never);

    await expect(service.operations()).resolves.toMatchObject({
      payouts: [{ status: "UNKNOWN", provider: "UNKNOWN", mode: "UNKNOWN", count: "2" }],
    });
  });
});
