export const FIXED_GST_RATE_BPS = 1_800;
export const FIXED_GST_CONFIG_VERSION = "fixed-18-v1";
export const DYNAMIC_GST_CONFIG_VERSION = "activ-gst-v1";

export type GstJurisdiction = "INTRA_STATE" | "INTER_STATE" | "UTGST";

export type GstRecipientClassification = "B2B" | "B2C";

export type SupplierTaxProfile = {
  profileVersion: string;
  legalName: string;
  tradeName: string;
  gstin: string;
  stateCode: string;
  stateName: string;
  registrationType: "REGULAR";
  registrationEffectiveFrom: string;
  address: Record<string, string>;
  approvalStatus: "APPROVED";
};

/** Client-approved registration. Additional registrations must be added as a
 * separately approved profile; no registration is inferred from an address. */
export const ACTIV_SUPPLIER_TAX_PROFILES: Readonly<Record<string, SupplierTaxProfile>> = {
  "activ-gst-v1": {
    profileVersion: "activ-gst-v1",
    legalName: "ACTIVPULSE BOOKING PRIVATE LIMITED",
    tradeName: "ACTIVPULSE BOOKING PRIVATE LIMITED",
    gstin: "33ABCCA3430E1ZD",
    stateCode: "33",
    stateName: "Tamil Nadu",
    registrationType: "REGULAR",
    registrationEffectiveFrom: "2025-03-28",
    approvalStatus: "APPROVED",
    address: {
      floor: "D10", buildingNumber: "18/19 A", buildingName: "Century Gardens",
      street: "Padmanabha Street", landmark: "Nehru Nagar", locality: "Chromepet",
      city: "Chennai", district: "Chennai", state: "Tamil Nadu", pincode: "600044", country: "India",
    },
  },
};

export type GstConfig = {
  enabled: boolean;
  jurisdiction: GstJurisdiction;
  supplierTaxProfileVersion?: string;
  recipientTaxClassification?: "B2B" | "B2C" | "UNRESOLVED";
  supplierStateCode?: string;
  customerBillingStateCode?: string;
  partnerBillingStateCode?: string;
  partnerGstin?: string;
  partnerGstinVerified?: boolean;
  utgstStateCodes?: readonly string[];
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

function canonicalStateCode(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const raw = value.trim().toUpperCase();
  const names: Record<string, string> = {
    "ANDHRA PRADESH": "37", "ARUNACHAL PRADESH": "12", ASSAM: "18", BIHAR: "10",
    CHHATTISGARH: "22", GOA: "30", GUJARAT: "24", HARYANA: "06", "HIMACHAL PRADESH": "02",
    "JAMMU AND KASHMIR": "01", JHARKHAND: "20", KARNATAKA: "29", KERALA: "32", LADAKH: "38",
    "MADHYA PRADESH": "23", MAHARASHTRA: "27", MANIPUR: "14", MEGHALAYA: "17", MIZORAM: "15",
    NAGALAND: "13", ODISHA: "21", PUNJAB: "03", RAJASTHAN: "08", SIKKIM: "11", "TAMIL NADU": "33",
    TELANGANA: "36", TRIPURA: "16", UTTARAKHAND: "05", "UTTAR PRADESH": "09", "WEST BENGAL": "19",
    "ANDAMAN AND NICOBAR ISLANDS": "35", CHANDIGARH: "04", DELHI: "07", "DADRA AND NAGAR HAVELI AND DAMAN AND DIU": "26",
    LAKSHADWEEP: "31", PUDUCHERRY: "34",
  };
  const code = names[raw] ?? raw;
  return /^(0[1-9]|[12][0-9]|3[0-8]|97|99)$/.test(code) ? code : undefined;
}

function gstinIsStructurallyValid(value: unknown): boolean {
  if (typeof value !== "string") return false;
  const gstin = value.trim().toUpperCase();
  if (!/^(0[1-9]|[12][0-9]|3[0-8]|97|99)[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(gstin)) return false;
  const alphabet = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";
  let sum = 0;
  for (let index = 0; index < 14; index++) {
    const product = alphabet.indexOf(gstin[index]) * (index % 2 === 0 ? 1 : 2);
    sum += Math.floor(product / 36) + product % 36;
  }
  return gstin[14] === alphabet[(36 - (sum % 36)) % 36];
}

export type DynamicGstResolution = {
  supplier: SupplierTaxProfile;
  customer: { classification: "B2C"; stateCode: string; jurisdiction: GstJurisdiction };
  partner: { classification: GstRecipientClassification; stateCode: string; jurisdiction: GstJurisdiction };
};

/** Resolves tax jurisdiction independently for the customer fee and commission. */
export function resolveDynamicGst(
  input: Pick<GstConfig, "supplierTaxProfileVersion" | "customerBillingStateCode" | "partnerBillingStateCode" | "partnerGstin" | "partnerGstinVerified" | "utgstStateCodes">,
): DynamicGstResolution {
  const supplier = input.supplierTaxProfileVersion
    ? ACTIV_SUPPLIER_TAX_PROFILES[input.supplierTaxProfileVersion]
    : undefined;
  if (!supplier || supplier.approvalStatus !== "APPROVED")
    throw new Error("Approved supplier GST profile is required");
  const customerState = canonicalStateCode(input.customerBillingStateCode);
  const partnerState = canonicalStateCode(input.partnerBillingStateCode);
  if (!customerState) throw new Error("Customer billing state is required for GST-enabled checkout");
  if (!partnerState) throw new Error("Partner billing state is required for GST-enabled checkout");
  const utgstStates = new Set((input.utgstStateCodes ?? []).map(canonicalStateCode).filter(Boolean) as string[]);
  const jurisdiction = (state: string): GstJurisdiction =>
    state === supplier.stateCode ? (utgstStates.has(state) ? "UTGST" : "INTRA_STATE") : "INTER_STATE";
  const registeredPartner = input.partnerGstinVerified === true && gstinIsStructurallyValid(input.partnerGstin)
    && input.partnerGstin!.slice(0, 2) === partnerState;
  return {
    supplier,
    customer: { classification: "B2C", stateCode: customerState, jurisdiction: jurisdiction(customerState) },
    partner: { classification: registeredPartner ? "B2B" : "B2C", stateCode: partnerState, jurisdiction: jurisdiction(partnerState) },
  };
}

export function fixedGstConfigFromEnvironment(): GstConfig {
  const enabled = process.env.FINANCIAL_GST_ENABLED === "true";
  const jurisdiction = process.env.GST_TAX_JURISDICTION;
  if (!enabled) return { enabled: false, jurisdiction: "INTRA_STATE" };
  const profileVersion = process.env.GST_SUPPLIER_TAX_PROFILE_VERSION;
  const dynamic = profileVersion === DYNAMIC_GST_CONFIG_VERSION;
  if (dynamic && !ACTIV_SUPPLIER_TAX_PROFILES[profileVersion!])
    throw new Error("Approved supplier GST profile is required");
  if (!dynamic && jurisdiction !== "INTRA_STATE" && jurisdiction !== "INTER_STATE" && jurisdiction !== "UTGST")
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
    (!dynamic && (!recipient || (recipient !== "B2B" && recipient !== "B2C")))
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
    jurisdiction: dynamic ? "INTRA_STATE" : jurisdiction as GstJurisdiction,
    supplierTaxProfileVersion: profileVersion,
    recipientTaxClassification: dynamic ? "UNRESOLVED" : recipient === "B2B" || recipient === "B2C" ? recipient : "UNRESOLVED",
  };
}
