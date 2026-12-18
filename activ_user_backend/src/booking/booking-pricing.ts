export type DynamicChargeModel = "FLAT" | "PER_PERSON" | "PER_UNIT";
export type DynamicPricingBasis =
  | "SLOT"
  | "HOUR"
  | "ENTRY"
  | "SESSION"
  | "ROUND"
  | "RIDE"
  | "GAME"
  | "PACKAGE";

export interface PricingInterval {
  pricePaise: bigint;
  durationMinutes: number;
}

export interface DynamicPriceInput {
  chargeModel: DynamicChargeModel;
  pricingBasis: DynamicPricingBasis;
  billingIntervalMinutes: number;
  participantCount: number;
  resourceQuantity: number;
  intervals: PricingInterval[];
  occurrenceQuantity?: number;
}

function positiveInteger(value: number, label: string) {
  if (!Number.isSafeInteger(value) || value < 1)
    throw new Error(`${label} must be a positive whole number`);
}

/** Integer-paise pricing. A fractional paise is rejected, never rounded. */
export function calculateDynamicSubtotal(input: DynamicPriceInput): bigint {
  positiveInteger(input.participantCount, "Participant count");
  positiveInteger(input.resourceQuantity, "Resource quantity");
  positiveInteger(input.occurrenceQuantity ?? 1, "Occurrence quantity");
  if (input.intervals.length === 0) throw new Error("At least one interval is required");
  for (const interval of input.intervals) {
    positiveInteger(interval.durationMinutes, "Interval duration");
    if (interval.pricePaise < 0n) throw new Error("Price cannot be negative");
  }

  let base: bigint;
  if (input.pricingBasis === "HOUR") {
    positiveInteger(input.billingIntervalMinutes, "Billing interval");
    base = input.intervals.reduce((total, interval) => {
      const numerator = interval.pricePaise * BigInt(interval.durationMinutes);
      const divisor = BigInt(input.billingIntervalMinutes);
      if (numerator % divisor !== 0n)
        throw new Error("Configured rate produces a fractional paise");
      return total + numerator / divisor;
    }, 0n);
  } else if (input.pricingBasis === "SLOT") {
    base = input.intervals.reduce((total, interval) => total + interval.pricePaise, 0n);
  } else {
    if (input.intervals.length !== 1)
      throw new Error(`${input.pricingBasis} pricing cannot span multiple slots`);
    base = input.intervals[0].pricePaise;
  }

  const occurrenceMultiplier = input.pricingBasis === "SLOT" || input.pricingBasis === "HOUR"
    ? 1n : BigInt(input.occurrenceQuantity ?? 1);
  const chargeMultiplier = input.chargeModel === "PER_PERSON"
    ? BigInt(input.participantCount)
    : BigInt(input.resourceQuantity);
  return base * chargeMultiplier * occurrenceMultiplier;
}
