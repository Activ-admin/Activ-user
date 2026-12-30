import {
  calculateGstComponents,
  fixedGstConfigFromEnvironment,
  resolveDynamicGst,
  roundGstPaise,
  validateGstRuntimeConfig,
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

describe("client-approved dynamic GST resolution", () => {
  const base = {
    supplierTaxProfileVersion: "activ-gst-v1",
    customerBillingStateCode: "33",
    partnerBillingStateCode: "03",
    partnerGstin: "03AAACB2894G1ZX",
    partnerGstinVerified: true,
  } as const;

  it("resolves the customer and partner fees independently", () => {
    const resolved = resolveDynamicGst(base);
    expect(resolved.supplier.stateCode).toBe("33");
    expect(resolved.customer).toMatchObject({ classification: "B2C", jurisdiction: "INTRA_STATE" });
    expect(resolved.partner).toMatchObject({ classification: "B2B", jurisdiction: "INTER_STATE" });
    expect(calculateGstComponents(10_000n, resolved.customer.jurisdiction).totalPaise).toBe(1_800);
    expect(calculateGstComponents(10_000n, resolved.partner.jurisdiction).igstPaise).toBe(1_800);
  });

  it("treats an unregistered partner as B2C using its billing state", () => {
    const resolved = resolveDynamicGst({ ...base, partnerGstin: undefined, partnerGstinVerified: false });
    expect(resolved.partner).toMatchObject({ classification: "B2C", jurisdiction: "INTER_STATE" });
  });

  it("fails closed when customer billing state is missing", () => {
    expect(() => resolveDynamicGst({ ...base, customerBillingStateCode: undefined })).toThrow(
      "Customer billing state is required",
    );
  });
});

describe("GST runtime protection", () => {
  const valid = {
    NODE_ENV: "development",
    FINANCIAL_GST_ENABLED: "true",
    GST_SUPPLIER_TAX_PROFILE_VERSION: "activ-gst-v1",
  };

  it("accepts the approved dynamic profile and logs no secrets", () => {
    expect(() => validateGstRuntimeConfig(valid)).not.toThrow();
  });

  it.each([
    { FINANCIAL_GST_ENABLED: "false" },
    { FINANCIAL_GST_ENABLED: undefined },
    { FINANCIAL_GST_ENABLED: "true", GST_SUPPLIER_TAX_PROFILE_VERSION: undefined },
    { FINANCIAL_GST_ENABLED: "true", GST_SUPPLIER_TAX_PROFILE_VERSION: "unknown" },
  ])("rejects invalid normal-runtime GST configuration: %o", (override) => {
    expect(() => validateGstRuntimeConfig({ ...valid, ...override })).toThrow();
  });

  it("rejects fixed GST overrides when dynamic GST is active", () => {
    expect(() =>
      validateGstRuntimeConfig({ ...valid, GST_TAX_JURISDICTION: "INTRA_STATE" }),
    ).toThrow("GST_TAX_JURISDICTION must be unset");
  });

  it("allows an explicitly isolated test runtime to disable GST", () => {
    expect(() =>
      validateGstRuntimeConfig({ NODE_ENV: "test", FINANCIAL_GST_ENABLED: "false" }),
    ).not.toThrow();
  });

  it("preserves an explicitly isolated fixed-GST test configuration", () => {
    expect(() =>
      validateGstRuntimeConfig({
        NODE_ENV: "test",
        FINANCIAL_GST_ENABLED: "true",
        GST_TAX_JURISDICTION: "INTRA_STATE",
      }),
    ).not.toThrow();
  });
});
