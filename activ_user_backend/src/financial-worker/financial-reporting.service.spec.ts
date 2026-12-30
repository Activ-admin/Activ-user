import { FinancialReportingService } from "./financial-reporting.service";

describe("financial ledger semantic reporting", () => {
  it("normalizes signed GST liabilities and excludes GST from gross revenue", async () => {
    const prisma = {
      $queryRaw: jest
        .fn()
        .mockResolvedValueOnce([
          {
            gross_customer_collections: 440120n,
            customer_refunds: 100000n,
            gross_partner_commission: 40000n,
            commission_reversals: 0n,
            customer_platform_fees: 34000n,
            platform_fee_reversals: 0n,
            commission_gst: 7200n,
            platform_fee_gst: 6120n,
            gst_reversals: 0n,
            net_gst_liability: 13320n,
            partner_entitlement: 352800n,
            platform_funded_discounts: 0n,
            gateway_expenses: 0n,
            payout_expenses: 0n,
          },
        ])
        .mockResolvedValueOnce([{ pending: 1800n }])
        .mockResolvedValueOnce([{
          customer_refunds: 100000n,
          settlement_allocations: 0n,
          cancellation_entitlement_reversals: 0n,
          commission_reversals: 0n,
        }]),
    } as never;

    const report = await new FinancialReportingService(prisma).ledgerReport();

    expect(report.grossActivFeeRevenue).toBe("74000");
    expect(report.netGstLiability).toBe("13320");
    expect(report.gstReversals).toBe("0");
    expect(report.pendingStatutoryGstReconciliation).toBe("1800");
    expect(report.reportingNotes).toContain(
      "GST_ON_PLATFORM_FEE is sign-normalized by account semantics; ABS is not used.",
    );
  });
});
