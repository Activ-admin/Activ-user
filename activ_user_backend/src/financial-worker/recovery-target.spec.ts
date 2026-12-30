import {
  parseRecoverySelection,
  validateEffectivePostgresIdentity,
  validateRecoveryDatabaseTarget,
} from "./recovery-target";

describe("financial recovery target guard", () => {
  const supabaseEnv = {
    ACTIV_SUPABASE_EXPECTED_HOST: "aws-0-ap-southeast-1.pooler.supabase.com",
    ACTIV_SUPABASE_EXPECTED_PORT: "6543",
    ACTIV_SUPABASE_EXPECTED_DATABASE: "postgres",
    ACTIV_SUPABASE_EXPECTED_USER: "postgres.dtlclswbgcukwplzjqmt",
    ACTIV_SUPABASE_EXPECTED_ROLE: "postgres",
  };

  it("defaults to the isolated local target", () => {
    expect(parseRecoverySelection(["--operation=resolve-stale-exceptions"]).target).toBe("local");
    expect(validateRecoveryDatabaseTarget("postgresql://u@127.0.0.1:55439/activ_gst_test", "local").redactedTarget)
      .toBe("postgresql://127.0.0.1:55439/activ_gst_test");
  });

  it("requires explicit Supabase target identity", () => {
    const selection = parseRecoverySelection(["--target=supabase", "--operation=resolve-stale-exceptions"]);
    expect(() => validateRecoveryDatabaseTarget(
      "postgresql://postgres.dtlclswbgcukwplzjqmt:secret@aws-0-ap-southeast-1.pooler.supabase.com:6543/postgres",
      selection.target,
      supabaseEnv,
    )).not.toThrow();
    expect(() => validateRecoveryDatabaseTarget(
      "postgresql://postgres.dtlclswbgcukwplzjqmt:secret@other.supabase.com:6543/postgres",
      selection.target,
      supabaseEnv,
    )).toThrow(/does not match/);
  });

  it("rejects remote phases, conflicting arguments and unapproved remote apply", () => {
    expect(() => parseRecoverySelection(["--target=supabase", "--phase=captures"])).toThrow(/only/);
    expect(() => parseRecoverySelection(["--phase=captures", "--operation=resolve-stale-exceptions"])).toThrow(/cannot be combined/);
    expect(() => parseRecoverySelection(["--target=supabase", "--operation=resolve-stale-exceptions", "--apply"]))
      .toThrow(/plan-fingerprint/);
    expect(() => parseRecoverySelection(["--operation=resolve-stale-exceptions", "--unexpected=value"]))
      .toThrow(/Unknown recovery argument/);
    expect(parseRecoverySelection([
      "--target=supabase", "--operation=resolve-test-unknown-payout", "--provider-verification=dashboard",
    ]).operation).toBe("resolve-test-unknown-payout");
    const fingerprint = "a".repeat(64);
    expect(parseRecoverySelection([
      "--target=supabase", "--operation=resolve-test-unknown-payout", "--provider-verification=api",
      `--plan-fingerprint=${fingerprint}`,
    ]).planFingerprint).toBe(fingerprint);
    expect(parseRecoverySelection([
      "--target=supabase", "--operation=resolve-stale-exceptions", `--plan-fingerprint=${fingerprint}`,
    ]).planFingerprint).toBe(fingerprint);
    for (const invalid of ["", "A".repeat(64), "g".repeat(64), "a".repeat(63)])
      expect(() => parseRecoverySelection([
        "--operation=resolve-stale-exceptions", `--plan-fingerprint=${invalid}`,
      ])).toThrow(/64 lowercase hexadecimal/);
    expect(() => parseRecoverySelection([
      "--operation=resume-approval", "--event-id=event", `--plan-fingerprint=${fingerprint}`,
    ])).toThrow(/approved historical/);
  });

  it("validates the effective PostgreSQL role independently of the pooler username", () => {
    const database = new URL("postgresql://postgres.dtlclswbgcukwplzjqmt:secret@aws-0-ap-southeast-1.pooler.supabase.com:6543/postgres");
    expect(() => validateEffectivePostgresIdentity({
      databaseName: "postgres", currentUser: "postgres", sessionUser: "postgres",
    }, "supabase", database, supabaseEnv)).not.toThrow();
    expect(() => validateEffectivePostgresIdentity({
      databaseName: "postgres", currentUser: "postgres.dtlclswbgcukwplzjqmt", sessionUser: "postgres.dtlclswbgcukwplzjqmt",
    }, "supabase", database, supabaseEnv)).toThrow(/PostgreSQL role/);
    expect(() => validateEffectivePostgresIdentity({
      databaseName: "other", currentUser: "postgres", sessionUser: "postgres",
    }, "supabase", database, supabaseEnv)).toThrow(/database/);
    expect(() => validateRecoveryDatabaseTarget(
      "postgresql://postgres.otherproject:secret@aws-0-ap-southeast-1.pooler.supabase.com:6543/postgres",
      "supabase", supabaseEnv,
    )).toThrow(/does not match/);
    expect(() => validateRecoveryDatabaseTarget(
      "postgresql://postgres.dtlclswbgcukwplzjqmt:secret@aws-0-ap-southeast-1.pooler.supabase.com:6543/other",
      "supabase", supabaseEnv,
    )).toThrow(/does not match/);
  });
});
