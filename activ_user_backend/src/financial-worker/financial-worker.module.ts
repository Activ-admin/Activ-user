import { Module } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { DatabaseModule } from "../database/database.module";
import { PaymentsService } from "../payments/payments.service";
import { FinancialWorkerService } from "./financial-worker.service";

export function validateWorkerConfig(config: Record<string, unknown>) {
  if (config.FINANCIAL_WORKER_ENABLED !== "true")
    throw new Error(
      "FINANCIAL_WORKER_ENABLED=true is required for the worker process",
    );
  if (!config.DATABASE_URL) throw new Error("DATABASE_URL is required");
  if (config.FINANCIAL_TIMEZONE && config.FINANCIAL_TIMEZONE !== "Asia/Kolkata")
    throw new Error("FINANCIAL_TIMEZONE must be Asia/Kolkata");
  if (config.SETTLEMENT_BATCH_MODE && config.SETTLEMENT_BATCH_MODE !== "DAILY")
    throw new Error("Only DAILY settlement batches are implemented");
  const provider = String(config.SETTLEMENT_PROVIDER ?? "DISABLED");
  if (!["DISABLED", "FAKE"].includes(provider))
    throw new Error(
      "Only DISABLED and FAKE settlement providers are implemented",
    );
  if (provider === "FAKE" && config.PAYOUT_FAKE_PROVIDER_ENABLED !== "true")
    throw new Error(
      "PAYOUT_FAKE_PROVIDER_ENABLED=true is required for FAKE payouts",
    );
  if (provider === "FAKE" && config.NODE_ENV === "production")
    throw new Error("The FAKE settlement provider is forbidden in production");
  if (
    !["CONFIRMED", "FAILED", "REVERSED", "TIMEOUT"].includes(
      String(config.FAKE_PAYOUT_RESULT ?? "CONFIRMED"),
    )
  )
    throw new Error("FAKE_PAYOUT_RESULT is invalid");
  if (
    config.PAYOUT_AUTOMATION_ENABLED === "true" &&
    config.PAYOUT_KILL_SWITCH !== "false"
  )
    throw new Error(
      "PAYOUT_KILL_SWITCH=false is required to enable payout automation",
    );
  return config;
}

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      cache: true,
      ignoreEnvFile: process.env.NODE_ENV === "production",
      validate: validateWorkerConfig,
    }),
    DatabaseModule,
  ],
  providers: [PaymentsService, FinancialWorkerService],
})
export class FinancialWorkerModule {}
