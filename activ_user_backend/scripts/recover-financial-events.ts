import "dotenv/config";
import { PrismaClient } from "@prisma/client";
import {
  historicalRecoveryFingerprint,
  recoverFinancialEvents,
  resolveHistoricalStaleExceptions,
  resolveHistoricalTestUnknownPayout,
  resumeApprovalBlockedCancellation,
  type RecoveryConfig,
} from "../src/financial-worker/financial-event-recovery";
import { RazorpayXService } from "../src/payments/razorpayx.service";
import {
  parseRecoverySelection,
  validateEffectivePostgresIdentity,
  validateRecoveryDatabaseTarget,
} from "../src/financial-worker/recovery-target";

let selection;
try {
  selection = parseRecoverySelection(process.argv.slice(2));
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  console.error("Usage: npm run financial:recover -- [--target=local|supabase] --operation=resolve-stale-exceptions|resolve-test-unknown-payout [--provider-verification=api|dashboard] [--apply --plan-fingerprint=<64 lowercase hex>] ");
  process.exit(1);
}

const confirmation = process.env.FINANCIAL_RECOVERY_CONFIRMATION;
if (selection.apply && confirmation !== "APPROVED-FINANCIAL-RECOVERY") {
  console.error("--apply requires FINANCIAL_RECOVERY_CONFIRMATION=APPROVED-FINANCIAL-RECOVERY");
  process.exit(1);
}
if (selection.target === "supabase" && selection.apply &&
    process.env.ACTIV_REMOTE_RECOVERY_AUTHORIZATION !== "APPROVED-REMOTE-FINANCIAL-RECOVERY") {
  console.error("Supabase --apply requires ACTIV_REMOTE_RECOVERY_AUTHORIZATION=APPROVED-REMOTE-FINANCIAL-RECOVERY");
  process.exit(1);
}

let database;
try {
  database = validateRecoveryDatabaseTarget(process.env.DATABASE_URL ?? "", selection.target);
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}

const config: RecoveryConfig = {
  cancellationAccountingEnabled: process.env.CANCELLATION_ACCOUNTING_ENABLED,
  cancellationGstReversalEnabled: process.env.CANCELLATION_GST_REVERSAL_ENABLED,
  cancellationSubsidyReversalEnabled: process.env.CANCELLATION_PLATFORM_SUBSIDY_REVERSAL_ENABLED,
};
// Bind Prisma explicitly to the URL that passed target validation. This prevents
// a second dotenv/config resolution from selecting a different connection.
const prisma = new PrismaClient({
  datasources: { db: { url: database.url.toString() } },
});
const work = (async () => {
  await prisma.$connect();
  const identity = (await prisma.$queryRaw<Array<{
    database_name: string;
    current_user: string;
    session_user: string;
  }>>`SELECT current_database() database_name, current_user, session_user`)[0];
  if (!identity) throw new Error("Effective PostgreSQL connection identity is unavailable");
  validateEffectivePostgresIdentity({
    databaseName: identity.database_name,
    currentUser: identity.current_user,
    sessionUser: identity.session_user,
  }, selection.target, database.url);
  const databaseIdentity = `${database.redactedTarget}|database:${identity.database_name}|role:${identity.current_user}`;
  if (selection.operation === "resolve-test-unknown-payout") {
    const provider = new RazorpayXService(prisma as never, {
      get: (key: string) => process.env[key],
    } as never);
    let evidence: {
      id: string; status: string; amount: number; currency: string;
      mode?: string; createdAt?: number; referenceId?: string; notesBookingId?: string; utr?: string;
      source: "TEST_API" | "DASHBOARD_OPERATOR"; providerNamespace: "RAZORPAYX_TEST";
    };
    let operatorAuthorization: string;
    if (selection.providerVerification === "api") {
      const payout = await provider.fetchPayoutForRecovery("pout_SrXneGxk8dPzb5");
      evidence = {
        id: payout.id!, status: payout.status!, amount: payout.amount!, currency: payout.currency!,
        mode: payout.mode ?? undefined, createdAt: payout.created_at ?? undefined, referenceId: payout.reference_id ?? undefined,
        notesBookingId: typeof payout.notes?.booking_id === "string" ? payout.notes.booking_id : undefined, utr: payout.utr ?? undefined,
        source: "TEST_API", providerNamespace: "RAZORPAYX_TEST",
      };
      operatorAuthorization = "READ_ONLY_RAZORPAYX_TEST_API_FETCH";
    } else {
      const confirmation = process.env.ACTIV_UNKNOWN_PAYOUT_DASHBOARD_CONFIRMATION;
      if (confirmation !== "CONFIRMED-RAZORPAYX-TEST-PAYOUT-pout_SrXneGxk8dPzb5")
        throw new Error("Dashboard verification requires ACTIV_UNKNOWN_PAYOUT_DASHBOARD_CONFIRMATION=CONFIRMED-RAZORPAYX-TEST-PAYOUT-pout_SrXneGxk8dPzb5");
      evidence = {
        id: "pout_SrXneGxk8dPzb5", status: "processed", amount: 200000, currency: "INR",
        mode: "IMPS", createdAt: 1779263882, referenceId: "booking_1779263882132", notesBookingId: "BOOKING_101",
        source: "DASHBOARD_OPERATOR", providerNamespace: "RAZORPAYX_TEST",
      };
      operatorAuthorization = confirmation;
    }
    return resolveHistoricalTestUnknownPayout(prisma, selection.apply, selection.planFingerprint,
      databaseIdentity, evidence, operatorAuthorization);
  }
  return selection.operation === "resolve-stale-exceptions"
    ? resolveHistoricalStaleExceptions(prisma, selection.apply, selection.planFingerprint, databaseIdentity)
    : selection.operation === "resume-approval"
      ? resumeApprovalBlockedCancellation(prisma, selection.eventId!, config, selection.apply)
      : recoverFinancialEvents(prisma, selection.phase!, selection.apply, config);
})();

work
  .then((result) => {
    const fingerprint = !Array.isArray(result) && "fingerprint" in result
      ? result.fingerprint
      : Array.isArray(result) ? historicalRecoveryFingerprint(result) : undefined;
    console.log(JSON.stringify({
      target: database.redactedTarget,
      result,
      ...(fingerprint ? { planFingerprint: fingerprint } : {}),
      mode: selection.apply ? "APPLY" : "DRY_RUN",
    }, null, 2));
  })
  .catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
