import { calculateNetPayoutPaise, calculateTdsPaise, TDS_RATE_BPS } from "./tds";

describe("settlement TDS", () => {
  it("calculates 0.1% with integer paise rounding", () => {
    expect(TDS_RATE_BPS).toBe(10);
    expect(calculateTdsPaise(105840n)).toBe(106n);
    expect(calculateNetPayoutPaise(105840n)).toBe(105734n);
  });

  it("handles zero and small entitlements without negative payouts", () => {
    expect(calculateTdsPaise(0n)).toBe(0n);
    expect(calculateTdsPaise(1n)).toBe(0n);
    expect(calculateNetPayoutPaise(1n)).toBe(1n);
  });

  it("calculates once on a consolidated entitlement", () => {
    const consolidated = 105840n + 105840n + 105840n;
    expect(calculateTdsPaise(consolidated)).toBe(318n);
    expect(calculateNetPayoutPaise(consolidated)).toBe(317202n);
    expect(calculateNetPayoutPaise(consolidated)).toBe(
      calculateNetPayoutPaise(consolidated),
    );
  });

  it("matches the approved GST-adjusted single-booking example", () => {
    // 120000 base - 18000 commission - 3240 commission GST = 98760 paise.
    expect(calculateTdsPaise(98760n)).toBe(99n);
    expect(calculateNetPayoutPaise(98760n)).toBe(98661n);
  });

  it("rounds only after consolidating multiple allocations", () => {
    const allocations = [33333n, 33333n, 32094n];
    const gross = allocations.reduce((sum, amount) => sum + amount, 0n);
    expect(gross).toBe(98760n);
    expect(calculateTdsPaise(gross)).toBe(99n);
    expect(allocations.reduce((sum, amount) => sum + calculateTdsPaise(amount), 0n)).toBe(98n);
  });
});
