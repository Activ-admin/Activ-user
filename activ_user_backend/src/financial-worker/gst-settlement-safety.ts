import { DYNAMIC_GST_CONFIG_VERSION, FIXED_GST_CONFIG_VERSION } from "../booking/gst";

export const GST_SETTLEMENT_REVIEW_CATEGORY = "GST_SETTLEMENT_REVIEW_REQUIRED";
export const GST_SETTLEMENT_REVIEW_REASON = "GST_SNAPSHOT_REQUIRES_REVIEW";

type Amount = number | bigint | undefined | null;

export type SettlementGstSafetySnapshot = {
  schemaVersion?: number;
  tax?: Amount;
  financial?: {
    netSlotAmountPaise?: Amount;
    partnerNetBasePaise?: Amount;
    partnerEntitlementPaise?: Amount;
    partnerCommission?: { amountPaise?: Amount };
    customerPlatformFee?: { amountPaise?: Amount };
  };
  gst?: {
    enabled?: boolean;
    configVersion?: string;
    rateBps?: Amount;
    totalGstPaise?: Amount;
    finalPartnerEntitlementPaise?: Amount;
    partnerCommission?: GstComponentSnapshot;
    customerPlatformFee?: GstComponentSnapshot;
  };
};

type GstComponentSnapshot = {
  taxableAmountPaise?: Amount;
  rateBps?: Amount;
  totalPaise?: Amount;
  cgstPaise?: Amount;
  sgstPaise?: Amount;
  igstPaise?: Amount;
  utgstPaise?: Amount;
};

export type SettlementGstSafetyContext = {
  capturedAt?: Date | string | null;
  historicalCompatibilityCutoffAt?: Date | string | null;
};

export type SettlementGstSafetyResult = {
  eligible: boolean;
  code:
    | "VALID_HISTORICAL_ZERO_GST"
    | "VALID_GST_SNAPSHOT"
    | "AMBIGUOUS_HISTORICAL_GST"
    | "INVALID_GST_SNAPSHOT";
  reason?: string;
};

function paise(value: Amount): bigint | null {
  if (typeof value === "bigint") return value >= 0n ? value : null;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0)
    return null;
  return BigInt(value);
}

function equal(value: Amount, expected: bigint): boolean {
  const actual = paise(value);
  return actual !== null && actual === expected;
}

function cutoffDate(value: Date | string | null | undefined): Date | null {
  if (!value) return null;
  const result = value instanceof Date ? new Date(value.getTime()) : new Date(value);
  return Number.isNaN(result.getTime()) ? null : result;
}

function validateComponent(component: GstComponentSnapshot | undefined): boolean {
  if (!component) return false;
  const total = paise(component.totalPaise);
  const cgst = paise(component.cgstPaise);
  const sgst = paise(component.sgstPaise);
  const igst = paise(component.igstPaise);
  const utgst = paise(component.utgstPaise);
  return (
    paise(component.taxableAmountPaise) !== null &&
    paise(component.rateBps) === 1_800n &&
    total !== null &&
    cgst !== null &&
    sgst !== null &&
    igst !== null &&
    utgst !== null &&
    cgst + sgst + igst + utgst === total
  );
}

export function assessSettlementGstSnapshot(
  snapshot: unknown,
  context: SettlementGstSafetyContext = {},
): SettlementGstSafetyResult {
  if (!snapshot || typeof snapshot !== "object")
    return { eligible: false, code: "INVALID_GST_SNAPSHOT", reason: "Financial snapshot is not an object" };

  const value = snapshot as SettlementGstSafetySnapshot;
  if (value.schemaVersion === 2) {
    const hasGst =
      value.gst?.enabled === true ||
      value.gst !== undefined ||
      (value.tax !== undefined && value.tax !== null && paise(value.tax) !== 0n);
    if (hasGst)
      return { eligible: false, code: "INVALID_GST_SNAPSHOT", reason: "Schema-version-2 snapshot contains GST evidence" };
    const legacyAmounts = [
      value.tax,
      value.financial?.netSlotAmountPaise,
      value.financial?.customerPlatformFee?.amountPaise,
      value.financial?.partnerCommission?.amountPaise,
      value.financial?.partnerEntitlementPaise,
    ];
    if (legacyAmounts.some((amount) => paise(amount) === null))
      return { eligible: false, code: "AMBIGUOUS_HISTORICAL_GST", reason: "Schema-version-2 snapshot lacks complete frozen financial evidence" };
    const cutoff = cutoffDate(context.historicalCompatibilityCutoffAt);
    const capturedAt = cutoffDate(context.capturedAt);
    if (!cutoff)
      return { eligible: false, code: "AMBIGUOUS_HISTORICAL_GST", reason: "GST historical compatibility cutoff is not configured" };
    if (!capturedAt)
      return { eligible: false, code: "AMBIGUOUS_HISTORICAL_GST", reason: "Schema-version-2 snapshot has no capture timestamp" };
    if (capturedAt >= cutoff)
      return { eligible: false, code: "INVALID_GST_SNAPSHOT", reason: "Schema-version-2 snapshot is at or after the approved GST compatibility cutoff" };
    return { eligible: true, code: "VALID_HISTORICAL_ZERO_GST" };
  }

  if (value.schemaVersion !== 3 || value.gst?.enabled !== true)
    return { eligible: false, code: "INVALID_GST_SNAPSHOT", reason: "GST-enabled settlement requires a schema-version-3 snapshot" };
  if (![DYNAMIC_GST_CONFIG_VERSION, FIXED_GST_CONFIG_VERSION].includes(value.gst.configVersion ?? ""))
    return { eligible: false, code: "INVALID_GST_SNAPSHOT", reason: "Unknown GST snapshot configuration version" };
  if (paise(value.gst.rateBps) !== 1_800n)
    return { eligible: false, code: "INVALID_GST_SNAPSHOT", reason: "GST snapshot rate is invalid" };
  if (!validateComponent(value.gst.partnerCommission) || !validateComponent(value.gst.customerPlatformFee))
    return { eligible: false, code: "INVALID_GST_SNAPSHOT", reason: "GST component evidence is incomplete or unbalanced" };

  const base = paise(value.financial?.partnerNetBasePaise ?? value.financial?.netSlotAmountPaise);
  const commission = paise(value.financial?.partnerCommission?.amountPaise);
  const partnerGst = paise(value.gst.partnerCommission?.totalPaise);
  const entitlement = base !== null && commission !== null && partnerGst !== null
    ? base - commission - partnerGst
    : null;
  const customerGst = paise(value.gst.customerPlatformFee?.totalPaise);
  const totalGst = paise(value.gst.totalGstPaise ?? value.tax);
  if (
    base === null || commission === null || partnerGst === null || entitlement === null || entitlement < 0n ||
    customerGst === null || totalGst === null || totalGst !== partnerGst + customerGst ||
    !equal(value.financial?.partnerEntitlementPaise, entitlement) ||
    !equal(value.gst.finalPartnerEntitlementPaise, entitlement)
  )
    return { eligible: false, code: "INVALID_GST_SNAPSHOT", reason: "Frozen commission GST or partner entitlement evidence is inconsistent" };

  return { eligible: true, code: "VALID_GST_SNAPSHOT" };
}

export function settlementGstCompatibilityCutoff(
  value: string | undefined | null,
): Date | null {
  return cutoffDate(value);
}
