import { spawnSync } from "node:child_process";
import { join } from "node:path";

function runCli(args: string[], overrides: Record<string, string> = {}) {
  return spawnSync(process.execPath, [
    join(process.cwd(), "node_modules/ts-node/dist/bin.js"),
    "--transpile-only", join(process.cwd(), "scripts/recover-financial-events.ts"), ...args,
  ], {
    cwd: process.cwd(), encoding: "utf8",
    env: {
      ...process.env,
      DATABASE_URL: "postgresql://activ_integration@127.0.0.1:55439/activ_gst_test",
      FINANCIAL_RECOVERY_CONFIRMATION: "",
      ACTIV_REMOTE_RECOVERY_AUTHORIZATION: "",
      ...overrides,
    },
  });
}

describe("historical recovery CLI argument validation", () => {
  const fingerprint = "a".repeat(64);

  it("accepts valid fingerprints for both historical operations before authorization checks", () => {
    for (const operation of ["resolve-stale-exceptions", "resolve-test-unknown-payout"]) {
      const result = runCli([
        "--target=supabase", `--operation=${operation}`,
        ...(operation === "resolve-test-unknown-payout" ? ["--provider-verification=dashboard"] : []),
        `--plan-fingerprint=${fingerprint}`, "--apply",
      ]);
      expect(result.stdout + result.stderr).toContain("FINANCIAL_RECOVERY_CONFIRMATION");
      expect(result.stdout + result.stderr).not.toContain("valid only for approved historical");
    }
  });

  it("rejects malformed and unsupported fingerprints at the actual entrypoint", () => {
    expect(runCli(["--target=supabase", "--operation=resolve-stale-exceptions", "--plan-fingerprint="]).stderr)
      .toContain("64 lowercase hexadecimal");
    expect(runCli(["--target=supabase", "--operation=resume-approval", "--event-id=event", `--plan-fingerprint=${fingerprint}`]).stderr)
      .toContain("approved historical");
    expect(runCli(["--target=supabase", "--operation=resolve-stale-exceptions", "--apply"]).stderr)
      .toContain("plan-fingerprint");
    const remoteAuthMissing = runCli([
      "--target=supabase", "--operation=resolve-stale-exceptions",
      `--plan-fingerprint=${fingerprint}`, "--apply",
    ], { FINANCIAL_RECOVERY_CONFIRMATION: "APPROVED-FINANCIAL-RECOVERY" });
    expect(remoteAuthMissing.stderr).toContain("ACTIV_REMOTE_RECOVERY_AUTHORIZATION");
  });

  it("documents both historical operations and provider verification in usage", () => {
    const result = runCli(["--unknown=value"]);
    const output = result.stdout + result.stderr;
    expect(output).toContain("resolve-stale-exceptions|resolve-test-unknown-payout");
    expect(output).toContain("--provider-verification=api|dashboard");
  });
});
