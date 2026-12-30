process.env.FINANCIAL_WORKER_ENABLED = "true";
process.env.DATABASE_URL = "postgresql://local/test";
process.env.SETTLEMENT_LATE_ARRIVAL_NEXT_CYCLE = "true";
process.env.EXTERNAL_FINANCIAL_OPERATIONS_ENABLED = "false";

// Environment must be set before Nest evaluates ConfigModule.
const workerModule =
// eslint-disable-next-line @typescript-eslint/no-require-imports
  require("./financial-worker.module") as typeof import("./financial-worker.module");
const { validateWorkerConfig } = workerModule;

const base = {
  FINANCIAL_WORKER_ENABLED: "true",
  DATABASE_URL: "postgresql://local/test",
  SETTLEMENT_LATE_ARRIVAL_NEXT_CYCLE: "true",
  EXTERNAL_FINANCIAL_OPERATIONS_ENABLED: "false",
  FINANCIAL_GST_ENABLED: "true",
  GST_SUPPLIER_TAX_PROFILE_VERSION: "activ-gst-v1",
};

describe("financial worker configuration", () => {
  it("requires an explicit boolean external-operation guard", () => {
    expect(() => validateWorkerConfig({ ...base, EXTERNAL_FINANCIAL_OPERATIONS_ENABLED: undefined })).toThrow(/exactly true or false/);
    expect(() => validateWorkerConfig({ ...base, EXTERNAL_FINANCIAL_OPERATIONS_ENABLED: "yes" })).toThrow(/exactly true or false/);
  });
  it("forbids fake settlement evidence in production", () => {
    expect(() =>
      validateWorkerConfig({
        ...base,
        NODE_ENV: "production",
        SETTLEMENT_PROVIDER: "FAKE",
        PAYOUT_FAKE_PROVIDER_ENABLED: "true",
      }),
    ).toThrow(/forbidden in production/i);
  });

  it("keeps the production-safe disabled provider valid", () => {
    expect(
      validateWorkerConfig({
        ...base,
        NODE_ENV: "production",
        SETTLEMENT_PROVIDER: "DISABLED",
      }),
    ).toMatchObject({ SETTLEMENT_PROVIDER: "DISABLED" });
  });

  it("requires isolated RazorpayX credentials and NEFT mode", () => {
    expect(() =>
      validateWorkerConfig({ ...base, SETTLEMENT_PROVIDER: "RAZORPAYX" }),
    ).toThrow(/RAZORPAYX_KEY_ID/);
    expect(
      validateWorkerConfig({
        ...base,
        SETTLEMENT_PROVIDER: "RAZORPAYX",
        RAZORPAYX_KEY_ID: "rzp_test_key",
        RAZORPAYX_KEY_SECRET: "secret",
        RAZORPAYX_ACCOUNT_NUMBER: "account",
        RAZORPAYX_MODE: "TEST",
        BANK_DATA_ENCRYPTION_KEY: "test-key-present",
        PAYOUT_MODE: "NEFT",
        PAYOUT_AUTOMATION_ENABLED: "false",
        PAYOUT_KILL_SWITCH: "true",
      }),
    ).toMatchObject({ RAZORPAYX_MODE: "TEST" });
  });

  it("rejects Test and Live credential mismatches", () => {
    expect(() => validateWorkerConfig({
      ...base,
      SETTLEMENT_PROVIDER: "RAZORPAYX",
      RAZORPAYX_KEY_ID: "rzp_live_key",
      RAZORPAYX_KEY_SECRET: "secret",
      RAZORPAYX_ACCOUNT_NUMBER: "account",
      RAZORPAYX_MODE: "TEST",
      BANK_DATA_ENCRYPTION_KEY: "test-key-present",
    })).toThrow(/does not match/);
  });

  it("fails closed for unapproved automated refund allocation policies", () => {
    expect(() => validateWorkerConfig({
      ...base, REFUND_ENTITLEMENT_POLICY: "PROPORTIONAL",
    })).toThrow(/MANUAL_REVIEW/);
  });

  it("fails closed when the approved late-arrival policy is absent or disabled", () => {
    expect(() => validateWorkerConfig({ ...base, SETTLEMENT_LATE_ARRIVAL_NEXT_CYCLE: undefined }))
      .toThrow(/SETTLEMENT_LATE_ARRIVAL_NEXT_CYCLE=true/);
    expect(() => validateWorkerConfig({ ...base, SETTLEMENT_LATE_ARRIVAL_NEXT_CYCLE: "false" }))
      .toThrow(/SETTLEMENT_LATE_ARRIVAL_NEXT_CYCLE=true/);
  });
});
