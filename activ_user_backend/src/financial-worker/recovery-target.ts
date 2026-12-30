export type RecoveryTarget = "local" | "supabase";

export type RecoveryCliSelection = {
  target: RecoveryTarget;
  phase?: "captures" | "cancellation";
  operation?: "resolve-stale-exceptions" | "resolve-test-unknown-payout" | "resume-approval";
  eventId?: string;
  apply: boolean;
  planFingerprint?: string;
  providerVerification?: "api" | "dashboard";
};

export type EffectivePostgresIdentity = {
  databaseName: string;
  currentUser: string;
  sessionUser: string;
};

export function parseRecoverySelection(argv: string[]): RecoveryCliSelection {
  const values = new Map<string, string>();
  const flags = new Set<string>();
  const allowedKeys = new Set([
    "target", "phase", "operation", "event-id", "plan-fingerprint", "provider-verification",
  ]);
  for (const arg of argv) {
    if (arg === "--apply") flags.add(arg);
    else if (arg.startsWith("--") && arg.includes("=")) {
      const [key, ...rest] = arg.slice(2).split("=");
      if (!allowedKeys.has(key)) throw new Error(`Unknown recovery argument: --${key}`);
      if (values.has(key)) throw new Error(`Duplicate recovery argument: --${key}`);
      values.set(key, rest.join("="));
    } else throw new Error(`Unknown recovery argument: ${arg}`);
  }
  const target = (values.get("target") ?? "local") as RecoveryTarget;
  if (!(["local", "supabase"] as string[]).includes(target))
    throw new Error("--target must be local or supabase");
  const phase = values.get("phase") as RecoveryCliSelection["phase"];
  const operation = values.get("operation") as RecoveryCliSelection["operation"];
  if (phase && !["captures", "cancellation"].includes(phase))
    throw new Error("--phase must be captures or cancellation");
  if (operation && !["resolve-stale-exceptions", "resolve-test-unknown-payout", "resume-approval"].includes(operation))
    throw new Error("Unsupported recovery operation");
  if (phase && operation) throw new Error("--phase and --operation cannot be combined");
  if (!phase && !operation) throw new Error("A recovery phase or operation is required");
  const eventId = values.get("event-id");
  if (eventId && operation !== "resume-approval")
    throw new Error("--event-id is valid only with --operation=resume-approval");
  if (operation === "resume-approval" && !eventId)
    throw new Error("--operation=resume-approval requires --event-id=<uuid>");
  const planFingerprint = values.get("plan-fingerprint");
  if (values.has("plan-fingerprint") &&
      operation !== "resolve-stale-exceptions" && operation !== "resolve-test-unknown-payout")
    throw new Error("--plan-fingerprint is valid only for approved historical recovery operations");
  if (values.has("plan-fingerprint") && !/^[0-9a-f]{64}$/.test(planFingerprint ?? ""))
    throw new Error("--plan-fingerprint must contain exactly 64 lowercase hexadecimal characters");
  if (target === "supabase" && phase)
    throw new Error("Supabase target supports only approved historical operations");
  const providerVerification = values.get("provider-verification") as RecoveryCliSelection["providerVerification"];
  if (providerVerification && !["api", "dashboard"].includes(providerVerification))
    throw new Error("--provider-verification must be api or dashboard");
  if (operation === "resolve-test-unknown-payout" && !providerVerification)
    throw new Error("TEST payout recovery requires --provider-verification=api|dashboard");
  if (providerVerification && operation !== "resolve-test-unknown-payout")
    throw new Error("--provider-verification is valid only for TEST payout recovery");
  if (target === "supabase" && operation !== "resolve-stale-exceptions" && operation !== "resolve-test-unknown-payout")
    throw new Error("Supabase target supports only approved historical operations");
  if (target === "supabase" && !planFingerprint && flags.has("--apply"))
    throw new Error("Supabase apply requires --plan-fingerprint=<reviewed-dry-run-fingerprint>");
  return { target, phase, operation, eventId, apply: flags.has("--apply"), planFingerprint, providerVerification };
}

export function validateRecoveryDatabaseTarget(
  rawUrl: string,
  target: RecoveryTarget,
  env: NodeJS.ProcessEnv = process.env,
): { redactedTarget: string; url: URL } {
  let url: URL;
  try { url = new URL(rawUrl); } catch { throw new Error("Recovery requires an explicit DATABASE_URL"); }
  if (target === "local") {
    if (url.hostname !== "127.0.0.1" || url.port !== "55439" || url.pathname !== "/activ_gst_test")
      throw new Error("Local recovery is restricted to 127.0.0.1:55439/activ_gst_test");
  } else {
    const expectedHost = env.ACTIV_SUPABASE_EXPECTED_HOST;
    const expectedPort = env.ACTIV_SUPABASE_EXPECTED_PORT ?? "6543";
    const expectedDatabase = env.ACTIV_SUPABASE_EXPECTED_DATABASE ?? "postgres";
    const expectedPoolerUser = env.ACTIV_SUPABASE_EXPECTED_USER;
    if (!expectedHost || !expectedPoolerUser || !env.ACTIV_SUPABASE_EXPECTED_ROLE)
      throw new Error("Supabase recovery requires independently configured host, pooler user and PostgreSQL role");
    if (url.hostname !== expectedHost || url.port !== expectedPort ||
        url.pathname !== `/${expectedDatabase}` || url.username !== expectedPoolerUser)
      throw new Error("Configured DATABASE_URL does not match the independently configured Supabase target");
    if (!url.hostname.endsWith(".supabase.com"))
      throw new Error("Supabase recovery target must be a Supabase hostname");
  }
  return { url, redactedTarget: `${url.protocol}//${url.hostname}:${url.port}${url.pathname}` };
}

export function validateEffectivePostgresIdentity(
  identity: EffectivePostgresIdentity,
  target: RecoveryTarget,
  database: URL,
  env: NodeJS.ProcessEnv = process.env,
): void {
  if (identity.databaseName !== database.pathname.slice(1))
    throw new Error("Effective PostgreSQL database does not match the validated recovery target");
  if (target !== "supabase") return;
  const expectedRole = env.ACTIV_SUPABASE_EXPECTED_ROLE;
  if (!expectedRole)
    throw new Error("Supabase recovery requires ACTIV_SUPABASE_EXPECTED_ROLE");
  if (identity.currentUser !== expectedRole || identity.sessionUser !== expectedRole)
    throw new Error("Effective PostgreSQL role does not match ACTIV_SUPABASE_EXPECTED_ROLE");
}
