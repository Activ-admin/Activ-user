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
  return {
    enabled: true,
    jurisdiction,
    supplierTaxProfileVersion: process.env.GST_SUPPLIER_TAX_PROFILE_VERSION,
    recipientTaxClassification: recipient === "B2B" || recipient === "B2C" ? recipient : "UNRESOLVED",
  };
}
