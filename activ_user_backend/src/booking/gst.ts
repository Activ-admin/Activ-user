export const FIXED_GST_RATE_BPS = 1_800;
export const FIXED_GST_CONFIG_VERSION = "fixed-18-v1";

export type GstJurisdiction = "INTRA_STATE" | "INTER_STATE" | "UTGST";

export type GstConfig = {
  enabled: boolean;
  jurisdiction: GstJurisdiction;
  supplierTaxProfileVersion?: string;
  recipientTaxClassification?: "B2B" | "B2C" | "UNRESOLVED";
};

export type GstComponents = {
  taxableAmountPaise: number;
  rateBps: number;
  totalPaise: number;
  cgstPaise: number;
  sgstPaise: number;
  igstPaise: number;
  utgstPaise: number;
};

export function roundGstPaise(amountPaise: bigint, rateBps = FIXED_GST_RATE_BPS): bigint {
  if (amountPaise < 0n || rateBps !== FIXED_GST_RATE_BPS)
    throw new RangeError("Invalid fixed GST input");
  return (amountPaise * BigInt(rateBps) + 5_000n) / 10_000n;
}

function safeNumber(value: bigint): number {
  const result = Number(value);
  if (!Number.isSafeInteger(result)) throw new RangeError("GST amount exceeds JSON integer range");
  return result;
}

export function calculateGstComponents(
  taxableAmountPaise: bigint,
  jurisdiction: GstJurisdiction,
): GstComponents {
  const total = roundGstPaise(taxableAmountPaise);
  let cgst = 0n;
  let sgst = 0n;
  let igst = 0n;
  let utgst = 0n;
  if (jurisdiction === "INTER_STATE") igst = total;
  else if (jurisdiction === "UTGST") {
    cgst = (total + 1n) / 2n;
    utgst = total - cgst;
  } else {
    cgst = (total + 1n) / 2n;
    sgst = total - cgst;
  }
  return {
    taxableAmountPaise: safeNumber(taxableAmountPaise),
    rateBps: FIXED_GST_RATE_BPS,
    totalPaise: safeNumber(total),
    cgstPaise: safeNumber(cgst),
    sgstPaise: safeNumber(sgst),
    igstPaise: safeNumber(igst),
    utgstPaise: safeNumber(utgst),
  };
}

export function fixedGstConfigFromEnvironment(): GstConfig {
  const enabled = process.env.FINANCIAL_GST_ENABLED === "true";
  const jurisdiction = process.env.GST_TAX_JURISDICTION;
  if (!enabled) return { enabled: false, jurisdiction: "INTRA_STATE" };
  if (jurisdiction !== "INTRA_STATE" && jurisdiction !== "INTER_STATE" && jurisdiction !== "UTGST")
    throw new Error("GST_TAX_JURISDICTION is required when fixed GST is enabled");
  const recipient = process.env.GST_RECIPIENT_CLASSIFICATION;
  const nodeEnv = process.env.NODE_ENV;
  const appEnv = process.env.APP_ENV;
  const demoPayment = process.env.DEMO_PAYMENT;
  if (nodeEnv === "production" && appEnv === "test")
    throw new Error("NODE_ENV=production and APP_ENV=test is contradictory");
  const isolatedTest =
    nodeEnv === "test" || (nodeEnv !== "production" && appEnv === "test");
  if (!isolatedTest && nodeEnv !== "production" && demoPayment !== "true" && demoPayment !== "false")
    throw new Error(
      "DEMO_PAYMENT must be explicitly true or false when GST is enabled outside isolated TEST workflows",
    );
  // DEMO_PAYMENT is the canonical customer-payment mode. RAZORPAYX_MODE only
  // controls partner payouts and must never weaken this customer GST gate.
  const liveCustomerPayments = !isolatedTest && demoPayment !== "true";
  if (
    liveCustomerPayments &&
    (!recipient || (recipient !== "B2B" && recipient !== "B2C"))
  )
    throw new Error(
      "GST_RECIPIENT_CLASSIFICATION must be B2B or B2C before live GST processing",
    );
  if (liveCustomerPayments && !process.env.GST_SUPPLIER_TAX_PROFILE_VERSION)
    throw new Error(
      "GST_SUPPLIER_TAX_PROFILE_VERSION is required before live GST processing",
    );
  return {
    enabled: true,
    jurisdiction,
    supplierTaxProfileVersion: process.env.GST_SUPPLIER_TAX_PROFILE_VERSION,
    recipientTaxClassification: recipient === "B2B" || recipient === "B2C" ? recipient : "UNRESOLVED",
  };
}
