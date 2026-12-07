process.env.FINANCIAL_WORKER_ENABLED = "true";
process.env.DATABASE_URL = "postgresql://local/test";

const { validateWorkerConfig } =
  require("./financial-worker.module") as typeof import("./financial-worker.module");

const base = {
  FINANCIAL_WORKER_ENABLED: "true",
  DATABASE_URL: "postgresql://local/test",
};

describe("financial worker configuration", () => {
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
        RAZORPAYX_KEY_ID: "key",
        RAZORPAYX_KEY_SECRET: "secret",
        RAZORPAYX_ACCOUNT_NUMBER: "account",
        RAZORPAYX_MODE: "TEST",
        PAYOUT_MODE: "NEFT",
        PAYOUT_AUTOMATION_ENABLED: "false",
        PAYOUT_KILL_SWITCH: "true",
      }),
    ).toMatchObject({ RAZORPAYX_MODE: "TEST" });
  });
});
