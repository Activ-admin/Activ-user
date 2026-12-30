import { Module } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { DatabaseModule } from "../database/database.module";
import { PaymentsService } from "../payments/payments.service";
import { RazorpayXService } from "../payments/razorpayx.service";
import { FinancialWorkerService } from "./financial-worker.service";
import { validateRazorpayXCredentialMode } from "../payments/razorpayx-config";
import { validateExternalFinancialOperationsConfig } from "../common/external-financial-operations";
import { validateGstRuntimeConfig } from "../booking/gst";

export function validateWorkerConfig(config: Record<string, unknown>) {
  validateExternalFinancialOperationsConfig(config);
  validateGstRuntimeConfig(config);
  if (config.FINANCIAL_WORKER_ENABLED !== "true")
    throw new Error(
      "FINANCIAL_WORKER_ENABLED=true is required for the worker process",
    );
  if (!config.DATABASE_URL) throw new Error("DATABASE_URL is required");
  if (config.SETTLEMENT_LATE_ARRIVAL_NEXT_CYCLE !== "true")
    throw new Error(
      "SETTLEMENT_LATE_ARRIVAL_NEXT_CYCLE=true is required for the approved settlement policy",
    );
  if (config.FINANCIAL_TIMEZONE && config.FINANCIAL_TIMEZONE !== "Asia/Kolkata")
    throw new Error("FINANCIAL_TIMEZONE must be Asia/Kolkata");
  if (config.SETTLEMENT_BATCH_MODE && config.SETTLEMENT_BATCH_MODE !== "DAILY")
    throw new Error("Only DAILY settlement batches are implemented");
  if (String(config.REFUND_ENTITLEMENT_POLICY ?? "MANUAL_REVIEW") !== "MANUAL_REVIEW")
    throw new Error("Only the fail-closed MANUAL_REVIEW refund entitlement policy is approved");
  const provider = String(config.SETTLEMENT_PROVIDER ?? "DISABLED");
  if (!["DISABLED", "FAKE", "RAZORPAYX"].includes(provider))
    throw new Error(
      "Only DISABLED, FAKE and RAZORPAYX settlement providers are implemented",
    );
  if (provider === "FAKE" && config.PAYOUT_FAKE_PROVIDER_ENABLED !== "true")
    throw new Error(
      "PAYOUT_FAKE_PROVIDER_ENABLED=true is required for FAKE payouts",
    );
  if (provider === "FAKE" && config.NODE_ENV === "production")
    throw new Error("The FAKE settlement provider is forbidden in production");
  if (provider === "RAZORPAYX") {
    for (const key of [
      "RAZORPAYX_KEY_ID",
      "RAZORPAYX_KEY_SECRET",
      "RAZORPAYX_ACCOUNT_NUMBER",
      "RAZORPAYX_MODE",
      "BANK_DATA_ENCRYPTION_KEY",
    ])
      if (!config[key]) throw new Error(`${key} is required for RazorpayX`);
    validateRazorpayXCredentialMode(config);
    if (String(config.PAYOUT_MODE ?? "NEFT") !== "NEFT")
      throw new Error("Only NEFT payouts are implemented");
  }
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
  providers: [PaymentsService, RazorpayXService, FinancialWorkerService],
})
export class FinancialWorkerModule {}
