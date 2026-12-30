export const TDS_RATE_BPS = 10;

/** Round half up using integer paise; never converts financial values to Number. */
export function calculateTdsPaise(entitlementPaise: bigint, rateBps = TDS_RATE_BPS): bigint {
  if (entitlementPaise < 0n) throw new Error("TDS entitlement cannot be negative");
  if (!Number.isInteger(rateBps) || rateBps < 0 || rateBps > 10_000)
    throw new Error("Invalid TDS rate");
  return (entitlementPaise * BigInt(rateBps) + 5_000n) / 10_000n;
}

export function calculateNetPayoutPaise(entitlementPaise: bigint, rateBps = TDS_RATE_BPS): bigint {
  const tds = calculateTdsPaise(entitlementPaise, rateBps);
  return entitlementPaise - tds;
}
