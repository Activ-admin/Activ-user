import { PrismaClient } from "@prisma/client";
import {
  recoverFinancialEvents,
  type RecoveryConfig,
} from "../src/financial-worker/financial-event-recovery";

const args = new Set(process.argv.slice(2));
const phaseArg = process.argv.find((arg) => arg.startsWith("--phase="));
const phase = phaseArg?.split("=")[1] as "captures" | "cancellation" | undefined;
const apply = args.has("--apply");
const confirmation = process.env.FINANCIAL_RECOVERY_CONFIRMATION;

if (!phase || !["captures", "cancellation"].includes(phase)) {
  console.error("Usage: npm run financial:recover -- --phase=captures|cancellation [--apply]");
  process.exit(1);
}
if (apply && confirmation !== "APPROVED-FINANCIAL-RECOVERY") {
  console.error("--apply requires FINANCIAL_RECOVERY_CONFIRMATION=APPROVED-FINANCIAL-RECOVERY");
  process.exit(1);
}

const config: RecoveryConfig = {
  cancellationAccountingEnabled: process.env.CANCELLATION_ACCOUNTING_ENABLED,
  cancellationGstReversalEnabled: process.env.CANCELLATION_GST_REVERSAL_ENABLED,
  cancellationSubsidyReversalEnabled:
    process.env.CANCELLATION_PLATFORM_SUBSIDY_REVERSAL_ENABLED,
};
const prisma = new PrismaClient();

recoverFinancialEvents(prisma, phase, apply, config)
  .then((plan) => {
    console.log(JSON.stringify({ ...plan, mode: apply ? "APPLY" : "DRY_RUN" }, null, 2));
  })
  .catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
