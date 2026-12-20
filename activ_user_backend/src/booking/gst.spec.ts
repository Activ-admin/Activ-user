import { calculateGstComponents, roundGstPaise } from "./gst";

describe("fixed GST calculation", () => {
  it("uses half-up integer-paise rounding and split components", () => {
    expect(roundGstPaise(20_000n)).toBe(3_600n);
    expect(calculateGstComponents(20_000n, "INTRA_STATE")).toMatchObject({
      totalPaise: 3_600,
      cgstPaise: 1_800,
      sgstPaise: 1_800,
      igstPaise: 0,
    });
    expect(calculateGstComponents(20_000n, "INTER_STATE")).toMatchObject({
      totalPaise: 3_600,
      cgstPaise: 0,
      sgstPaise: 0,
      igstPaise: 3_600,
    });
  });

  it("allocates odd paise deterministically without imbalance", () => {
    const tax = calculateGstComponents(1n, "INTRA_STATE");
    expect(tax.totalPaise).toBe(tax.cgstPaise + tax.sgstPaise + tax.igstPaise + tax.utgstPaise);
  });
});
