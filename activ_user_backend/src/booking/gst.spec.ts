import {
  calculateGstComponents,
  fixedGstConfigFromEnvironment,
  roundGstPaise,
} from "./gst";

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

  it("fails closed for unresolved live production recipient configuration", () => {
    const previous = { ...process.env };
    process.env.NODE_ENV = "production";
    process.env.DEMO_PAYMENT = "false";
    delete process.env.APP_ENV;
    process.env.RAZORPAYX_MODE = "TEST";
    delete process.env.RAZORPAY_MODE;
    process.env.FINANCIAL_GST_ENABLED = "true";
    process.env.GST_TAX_JURISDICTION = "INTRA_STATE";
    delete process.env.GST_RECIPIENT_CLASSIFICATION;
    delete process.env.GST_SUPPLIER_TAX_PROFILE_VERSION;

    expect(() => fixedGstConfigFromEnvironment()).toThrow(
      "GST_RECIPIENT_CLASSIFICATION must be B2B or B2C",
    );
    process.env = previous;
  });

  it("keeps unresolved recipient classification available for TEST workflows", () => {
    const previous = { ...process.env };
    process.env.NODE_ENV = "test";
    process.env.RAZORPAYX_MODE = "LIVE";
    process.env.DEMO_PAYMENT = "true";
    process.env.FINANCIAL_GST_ENABLED = "true";
    process.env.GST_TAX_JURISDICTION = "INTRA_STATE";
    delete process.env.GST_RECIPIENT_CLASSIFICATION;
    delete process.env.GST_SUPPLIER_TAX_PROFILE_VERSION;

    expect(fixedGstConfigFromEnvironment()).toMatchObject({
      enabled: true,
      recipientTaxClassification: "UNRESOLVED",
    });
    process.env = previous;
  });

  it("does not let RazorpayX TEST mode bypass live customer GST validation", () => {
    const previous = { ...process.env };
    process.env.NODE_ENV = "production";
    process.env.DEMO_PAYMENT = "false";
    process.env.RAZORPAYX_MODE = "TEST";
    process.env.GST_TAX_JURISDICTION = "INTRA_STATE";
    process.env.FINANCIAL_GST_ENABLED = "true";
    process.env.GST_RECIPIENT_CLASSIFICATION = "B2C";
    delete process.env.GST_SUPPLIER_TAX_PROFILE_VERSION;

    expect(() => fixedGstConfigFromEnvironment()).toThrow(
      "GST_SUPPLIER_TAX_PROFILE_VERSION is required",
    );
    process.env = previous;
  });

  it("rejects contradictory production and test environment declarations", () => {
    const previous = { ...process.env };
    process.env.NODE_ENV = "production";
    process.env.APP_ENV = "test";
    process.env.DEMO_PAYMENT = "true";
    process.env.FINANCIAL_GST_ENABLED = "true";
    process.env.GST_TAX_JURISDICTION = "INTRA_STATE";

    expect(() => fixedGstConfigFromEnvironment()).toThrow(
      "NODE_ENV=production and APP_ENV=test is contradictory",
    );
    process.env = previous;
  });
});
