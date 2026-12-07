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
});
