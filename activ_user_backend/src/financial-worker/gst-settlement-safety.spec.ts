import {
  assessSettlementGstSnapshot,
} from "./gst-settlement-safety";
import { calculateTdsPaise } from "./tds";

const component = (taxableAmountPaise: number, totalPaise: number) => ({
  taxableAmountPaise,
  rateBps: 1_800,
  totalPaise,
  cgstPaise: 0,
  sgstPaise: 0,
  igstPaise: totalPaise,
  utgstPaise: 0,
});

const validGstSnapshot = () => ({
  schemaVersion: 3,
  tax: 5_400,
  financial: {
    netSlotAmountPaise: 120_000,
    partnerNetBasePaise: 120_000,
    partnerEntitlementPaise: 98_760,
    partnerCommission: { amountPaise: 18_000 },
  },
  gst: {
    enabled: true,
    configVersion: "activ-gst-v1",
    rateBps: 1_800,
    totalGstPaise: 5_400,
    finalPartnerEntitlementPaise: 98_760,
    partnerCommission: component(18_000, 3_240),
    customerPlatformFee: component(12_000, 2_160),
  },
});

describe("settlement GST snapshot safety", () => {
  it("allows a legitimate pre-GST schema-version-2 snapshot only before the approved cutoff", () => {
    const result = assessSettlementGstSnapshot(
      {
        schemaVersion: 2,
        tax: 0,
        financial: {
          netSlotAmountPaise: 100_000,
          customerPlatformFee: { amountPaise: 10_000 },
          partnerCommission: { amountPaise: 10_000 },
          partnerEntitlementPaise: 90_000,
        },
      },
      {
        capturedAt: "2026-12-19T12:00:00.000Z",
        historicalCompatibilityCutoffAt: "2026-12-20T00:00:00.000Z",
      },
    );
    expect(result).toMatchObject({ eligible: true, code: "VALID_HISTORICAL_ZERO_GST" });
  });

  it("rejects a schema-version-2 snapshot on or after the approved GST cutoff", () => {
    const result = assessSettlementGstSnapshot(
      {
        schemaVersion: 2,
        tax: 0,
        financial: {
          netSlotAmountPaise: 100_000,
          customerPlatformFee: { amountPaise: 10_000 },
          partnerCommission: { amountPaise: 10_000 },
          partnerEntitlementPaise: 90_000,
        },
      },
      {
        capturedAt: "2026-12-20T00:00:00.000Z",
        historicalCompatibilityCutoffAt: "2026-12-20T00:00:00.000Z",
      },
    );
    expect(result).toMatchObject({ eligible: false, code: "INVALID_GST_SNAPSHOT" });
  });

  it("holds an ambiguous schema-version-2 snapshot when management has not supplied a cutoff", () => {
    const result = assessSettlementGstSnapshot({ schemaVersion: 2, tax: 0 });
    expect(result).toMatchObject({ eligible: false, code: "AMBIGUOUS_HISTORICAL_GST" });
  });

  it("accepts a valid schema-version-3 frozen GST snapshot", () => {
    expect(assessSettlementGstSnapshot(validGstSnapshot())).toMatchObject({
      eligible: true,
      code: "VALID_GST_SNAPSHOT",
    });
  });

  it("rejects malformed GST components and inconsistent frozen entitlement", () => {
    const malformed = validGstSnapshot();
    malformed.gst.partnerCommission.totalPaise = 3_241;
    expect(assessSettlementGstSnapshot(malformed).eligible).toBe(false);

    const inconsistent = validGstSnapshot();
    inconsistent.financial.partnerEntitlementPaise = 98_759;
    expect(assessSettlementGstSnapshot(inconsistent).eligible).toBe(false);
  });

  it("keeps cancelled/refunded exclusion and consolidated TDS calculations outside this safety check", () => {
    const cancelled = validGstSnapshot();
    expect(assessSettlementGstSnapshot(cancelled).eligible).toBe(true);
    expect(calculateTdsPaise(98_760n)).toBe(99n);
  });
});
