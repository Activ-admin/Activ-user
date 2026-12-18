import { calculateDynamicSubtotal } from "./booking-pricing";

describe("calculateDynamicSubtotal", () => {
  const common = { participantCount: 3, resourceQuantity: 2 };

  it("adds slot rates and applies per-person charging", () => {
    expect(
      calculateDynamicSubtotal({
        ...common,
        chargeModel: "PER_PERSON",
        pricingBasis: "SLOT",
        billingIntervalMinutes: 60,
        intervals: [
          { pricePaise: 1000n, durationMinutes: 30 },
          { pricePaise: 1200n, durationMinutes: 30 },
        ],
      }),
    ).toBe(6600n);
  });

  it("keeps flat pricing unchanged when participant count changes", () => {
    const price = (participantCount: number) => calculateDynamicSubtotal({
      participantCount,
      resourceQuantity: 1,
      chargeModel: "FLAT",
      pricingBasis: "SLOT",
      billingIntervalMinutes: 60,
      intervals: [{ pricePaise: 2500n, durationMinutes: 60 }],
    });
    expect(price(1)).toBe(2500n);
    expect(price(20)).toBe(2500n);
  });

  it("multiplies flat pricing by selected resource quantity", () => {
    expect(calculateDynamicSubtotal({
      ...common,
      chargeModel: "FLAT",
      pricingBasis: "SLOT",
      billingIntervalMinutes: 60,
      intervals: [{ pricePaise: 2500n, durationMinutes: 60 }],
    })).toBe(5000n);
  });

  it("applies occurrence quantity to per-person rides", () => {
    expect(calculateDynamicSubtotal({
      participantCount: 2,
      resourceQuantity: 1,
      occurrenceQuantity: 3,
      chargeModel: "PER_PERSON",
      pricingBasis: "RIDE",
      billingIntervalMinutes: 60,
      intervals: [{ pricePaise: 500n, durationMinutes: 15 }],
    })).toBe(3000n);
  });

  it("prorates an hourly per-unit rate using integer paise", () => {
    expect(
      calculateDynamicSubtotal({
        ...common,
        chargeModel: "PER_UNIT",
        pricingBasis: "HOUR",
        billingIntervalMinutes: 60,
        intervals: [{ pricePaise: 12000n, durationMinutes: 90 }],
      }),
    ).toBe(36000n);
  });

  it("rejects fractional paise rather than rounding money", () => {
    expect(() =>
      calculateDynamicSubtotal({
        ...common,
        chargeModel: "FLAT",
        pricingBasis: "HOUR",
        billingIntervalMinutes: 60,
        intervals: [{ pricePaise: 1n, durationMinutes: 30 }],
      }),
    ).toThrow("fractional paise");
  });

  it("blocks multi-slot entry pricing because its meaning is ambiguous", () => {
    expect(() =>
      calculateDynamicSubtotal({
        ...common,
        chargeModel: "FLAT",
        pricingBasis: "ENTRY",
        billingIntervalMinutes: 60,
        intervals: [
          { pricePaise: 100n, durationMinutes: 30 },
          { pricePaise: 100n, durationMinutes: 30 },
        ],
      }),
    ).toThrow("cannot span multiple slots");
  });

  it.each([
    ["cricket turf", 100_000n, 20, 200_000n],
    ["badminton", 50_000n, 4, 100_000n],
  ])("prices the two-hour flat %s example", (_name, rate, participants, expected) => {
    expect(calculateDynamicSubtotal({
      chargeModel: "FLAT", pricingBasis: "HOUR", billingIntervalMinutes: 60,
      participantCount: participants as number, resourceQuantity: 1,
      intervals: [
        { pricePaise: rate as bigint, durationMinutes: 60 },
        { pricePaise: rate as bigint, durationMinutes: 60 },
      ],
    })).toBe(expected);
  });

  it("prices a four-person gym session without multiplying by duration", () => {
    expect(calculateDynamicSubtotal({
      chargeModel: "PER_PERSON", pricingBasis: "SESSION", billingIntervalMinutes: 60,
      participantCount: 4, resourceQuantity: 1,
      intervals: [{ pricePaise: 30_000n, durationMinutes: 120 }],
    })).toBe(120_000n);
  });

  it("prices two pool tables for two hours", () => {
    expect(calculateDynamicSubtotal({
      chargeModel: "PER_UNIT", pricingBasis: "HOUR", billingIntervalMinutes: 60,
      participantCount: 4, resourceQuantity: 2,
      intervals: [{ pricePaise: 20_000n, durationMinutes: 120 }],
    })).toBe(80_000n);
  });

  it("adds mixed flat slot prices once", () => {
    expect(calculateDynamicSubtotal({
      chargeModel: "FLAT", pricingBasis: "SLOT", billingIntervalMinutes: 60,
      participantCount: 1, resourceQuantity: 1,
      intervals: [
        { pricePaise: 50_000n, durationMinutes: 60 },
        { pricePaise: 70_000n, durationMinutes: 60 },
      ],
    })).toBe(120_000n);
  });

  it("prices a ninety-minute ₹600 hourly booking", () => {
    expect(calculateDynamicSubtotal({
      chargeModel: "FLAT", pricingBasis: "HOUR", billingIntervalMinutes: 60,
      participantCount: 1, resourceQuantity: 1,
      intervals: [{ pricePaise: 60_000n, durationMinutes: 90 }],
    })).toBe(90_000n);
  });
});
