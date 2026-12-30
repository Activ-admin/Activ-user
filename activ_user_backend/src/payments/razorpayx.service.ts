import { Injectable } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { Prisma } from "@prisma/client";
import { randomUUID } from "node:crypto";
import { PrismaService } from "../database/prisma.service";
import { decryptBankAccountNumber } from "../common/bank-data-crypto";
import { unknownPayoutEvidenceFingerprint } from "./unknown-payout-evidence";
import {
  assertExternalFinancialOperationEnabled,
  EXTERNAL_FINANCIAL_OPERATIONS_ENABLED,
} from "../common/external-financial-operations";
import {
  assessSettlementGstSnapshot,
  GST_SETTLEMENT_REVIEW_CATEGORY,
  GST_SETTLEMENT_REVIEW_REASON,
  settlementGstCompatibilityCutoff,
} from "../financial-worker/gst-settlement-safety";

type Mode = "TEST" | "LIVE";
export type Payout = {
  id?: string;
  fund_account_id?: string;
  amount?: number;
  currency?: string;
  status?: string;
  utr?: string | null;
  created_at?: number;
  status_details?: unknown;
  error?: unknown;
  mode?: string;
  reference_id?: string;
  notes?: Record<string, unknown>;
};
type Validation = {
  id?: string;
  status?: string;
  fund_account?: { id?: string };
  validation_results?: { account_status?: string; registered_name?: string };
  results?: { account_status?: string; registered_name?: string };
  status_details?: unknown;
};

export function razorpayXTransition(
  currentStatus: string,
  currentEventAt: Date | null,
  providerStatus: string,
  eventAt: Date,
) {
  const status = providerStatus.toLowerCase();
  const terminal = status === "processed" || status === "reversed";
  const failed = ["failed", "rejected", "cancelled"].includes(status);
  if (currentEventAt && currentEventAt > eventAt && status !== "reversed")
    return null;
  if (
    !terminal &&
    !failed &&
    ["CONFIRMED", "REVERSED", "FAILED"].includes(currentStatus)
  )
    return null;
  if (failed && ["CONFIRMED", "REVERSED"].includes(currentStatus)) return null;
  if (status === "processed" && currentStatus === "REVERSED") return null;
  return {
    terminal,
    failed,
    localStatus:
      status === "reversed"
        ? "REVERSED"
        : status === "processed"
          ? "CONFIRMED"
          : failed
            ? "FAILED"
            : "UNKNOWN",
    batchStatus:
      status === "reversed"
        ? "REVERSED"
        : status === "processed"
          ? "COMPLETED"
          : failed
            ? "FAILED"
            : "UNKNOWN",
  };
}

class RazorpayXError extends Error {
  constructor(
    message: string,
    readonly status: number | null,
    readonly payload?: unknown,
  ) {
    super(message);
  }

  get uncertain() {
    return (
      this.status === null ||
      this.status === 408 ||
      this.status === 429 ||
      this.status >= 500
    );
  }
}

@Injectable()
export class RazorpayXService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
  ) {}

  provider(): string {
    return `RAZORPAYX_${this.mode()}`;
  }

  /** Read-only TEST API lookup used by the narrowly scoped historical recovery CLI. */
  async fetchPayoutForRecovery(payoutId: string): Promise<Payout> {
    if (this.mode() !== "TEST") throw new Error("Historical recovery provider lookup is TEST-only");
    if (!this.configured()) throw new Error("RazorpayX TEST credentials are unavailable for read-only verification");
    return this.request<Payout>(`/payouts/${encodeURIComponent(payoutId)}`);
  }

  async executePayouts(): Promise<void> {
    if (!this.enabled()) return;
    await this.reopenRecoverableHeldBatches();
    await this.submitRecoverableAttempts();
    for (let count = 0; count < 20; count += 1) {
      const candidate = await this.prisma.$queryRaw<
        Array<{ id: string; bank_account_id: string; amount_paise: bigint }>
      >`
        SELECT id, bank_account_id, amount_paise FROM settlement_batches
        WHERE status = 'READY' AND finalized_at IS NOT NULL
          AND provider = ${this.provider()} AND eligibility_at <= now()
        ORDER BY eligibility_at LIMIT 1`;
      if (!candidate[0]) return;
      const fundAccountId = await this.ensureBeneficiary(
        candidate[0].bank_account_id,
      );
      if (!fundAccountId) {
        await this.holdBatch(candidate[0].id, "BENEFICIARY_UNAVAILABLE");
        continue;
      }
      const prepared = await this.prepareAttempt(
        candidate[0].id,
        fundAccountId,
      );
      if (!prepared) continue;
      await this.submitAttempt(prepared);
    }
  }

  private async reopenRecoverableHeldBatches(): Promise<void> {
    await this.prisma.$executeRaw`
      UPDATE settlement_batches batch SET status = 'READY', hold_reason = NULL,
        updated_at = now()
      WHERE batch.status = 'HELD' AND batch.finalized_at IS NOT NULL
        AND batch.provider = ${this.provider()}
        AND batch.eligibility_at <= now()
        AND batch.hold_reason IN ('BENEFICIARY_UNAVAILABLE', 'INSUFFICIENT_RAZORPAYX_FUNDING')
        AND NOT EXISTS (
          SELECT 1 FROM settlement_allocations allocation
          JOIN refunds refund ON refund.booking_id = allocation.booking_id
          WHERE allocation.batch_id = batch.id
            AND refund.status IN ('PENDING','PROCESSING','PROCESSED','EXCEPTION_REVIEW'))`;
  }

  async reconcilePayouts(): Promise<void> {
    if (!this.configured()) return;
    const attempts = await this.prisma.$queryRaw<
      Array<{ id: string; provider_reference: string }>
    >`
      SELECT id, provider_reference FROM payout_attempts
      WHERE provider = ${this.provider()} AND provider_reference IS NOT NULL
        AND (status = 'UNKNOWN' OR (status = 'CONFIRMED'
          AND updated_at > now() - interval '30 days'
          AND (last_reconciled_at IS NULL OR last_reconciled_at < now() - interval '1 hour')))
      ORDER BY COALESCE(last_reconciled_at, created_at) LIMIT 50`;
    for (const attempt of attempts) {
      try {
        const payout = await this.request<Payout>(
          `/payouts/${encodeURIComponent(attempt.provider_reference)}`,
        );
        await this.applyPayout(payout, new Date());
        await this.prisma
          .$executeRaw`UPDATE payout_attempts SET last_reconciled_at = now()
          WHERE id = ${attempt.id}::uuid`;
      } catch (error) {
        if (!(error instanceof RazorpayXError) || !error.uncertain) throw error;
      }
    }
  }

  async processWebhook(event: {
    event?: string;
    created_at?: number;
    payload?: Record<string, { entity?: unknown }>;
  }): Promise<void> {
    if (event.event?.startsWith("payout.")) {
      const payout = event.payload?.payout?.entity as Payout | undefined;
      if (payout?.id)
        await this.applyPayout(
          payout,
          this.dateFromEpoch(event.created_at) ?? new Date(),
        );
      return;
    }
    if (event.event?.startsWith("fund_account.validation.")) {
      const validation = event.payload?.["fund_account.validation"]?.entity as
        Validation | undefined;
      if (validation) await this.applyValidation(validation, event.event);
    }
  }

  private enabled(): boolean {
    return (
      this.config.get<string>("PAYOUT_AUTOMATION_ENABLED") === "true" &&
      this.config.get<string>("PAYOUT_KILL_SWITCH") === "false" &&
      this.config.get<string>("SETTLEMENT_PROVIDER") === "RAZORPAYX" &&
      this.configured()
    );
  }

  private configured(): boolean {
    return Boolean(
      this.config.get<string>("RAZORPAYX_KEY_ID") &&
      this.config.get<string>("RAZORPAYX_KEY_SECRET") &&
      this.config.get<string>("RAZORPAYX_ACCOUNT_NUMBER"),
    );
  }

  private async holdBatch(batchId: string, reason: string): Promise<void> {
    await this.prisma.$executeRaw`UPDATE settlement_batches
      SET status = 'HELD', hold_reason = ${reason}, updated_at = now()
      WHERE id = ${batchId}::uuid AND status = 'READY'`;
  }

  private mode(): Mode {
    const mode = this.config.get<string>("RAZORPAYX_MODE") ?? "TEST";
    if (mode !== "TEST" && mode !== "LIVE")
      throw new Error("RAZORPAYX_MODE must be TEST or LIVE");
    return mode;
  }

  private async ensureBeneficiary(bankId: string): Promise<string | null> {
    const rows = await this.prisma.$queryRaw<
      Array<{
        id: string;
        version: number;
        partner_id: string;
        legal_name: string;
        account_holder_name: string;
        account_number: string | null;
        account_number_ciphertext: string | null;
        ifsc_code: string;
        contact_id: string | null;
        fund_account_id: string | null;
        validation_id: string | null;
        validation_status: string | null;
      }>
    >`
      SELECT bank.id, bank.version, bank.partner_id, partner.legal_name,
        bank.account_holder_name, bank.account_number, bank.account_number_ciphertext,
        bank.ifsc_code,
        beneficiary.contact_id, beneficiary.fund_account_id,
        beneficiary.validation_id, beneficiary.validation_status
      FROM partner_bank_accounts bank JOIN partners partner ON partner.id = bank.partner_id
      LEFT JOIN razorpayx_beneficiaries beneficiary ON beneficiary.bank_account_id = bank.id
        AND beneficiary.bank_account_version = bank.version AND beneficiary.mode = ${this.mode()}
      WHERE bank.id = ${bankId}::uuid AND bank.status = 'APPROVED'
        AND bank.is_primary = true AND bank.beneficiary_approved_at IS NOT NULL
        AND partner_bank_payout_eligible(bank.partner_id, bank.id, bank.version)`;
    const bank = rows[0];
    if (!bank) return null;
    const bankAccountNumber = bank.account_number_ciphertext
      ? decryptBankAccountNumber(bank.account_number_ciphertext, [
          this.config.get<string>("BANK_DATA_ENCRYPTION_KEY"),
          this.config.get<string>("BANK_DATA_ENCRYPTION_KEY_PREVIOUS"),
        ])
      : bank.account_number;
    if (!bankAccountNumber)
      throw new Error("Bank account number is unavailable");
    const mode = this.mode();
    let contactId = bank.contact_id;
    let fundAccountId = bank.fund_account_id;
    let validationId = bank.validation_id;
    let validationStatus = bank.validation_status;

    if (!contactId) {
      const contact = await this.request<{ id?: string }>("/contacts", {
        method: "POST",
        body: {
          name: bank.legal_name.slice(0, 50),
          type: "vendor",
          reference_id: bank.partner_id,
          notes: { partnerId: bank.partner_id },
        },
      });
      if (!contact.id) throw new Error("RazorpayX contact response has no id");
      contactId = contact.id;
      await this.updateBeneficiary(bank.id, bank.version, {
        mode,
        contactId,
        fundAccountId: null,
        validationId: null,
        validationStatus: null,
        validationResult: null,
        validatedAt: null,
      });
    }
    if (!fundAccountId) {
      const fund = await this.request<{ id?: string }>("/fund_accounts", {
        method: "POST",
        body: {
          contact_id: contactId,
          account_type: "bank_account",
          bank_account: {
            name: bank.account_holder_name,
            ifsc: bank.ifsc_code,
            account_number: bankAccountNumber,
          },
        },
      });
      if (!fund.id)
        throw new Error("RazorpayX fund account response has no id");
      fundAccountId = fund.id;
      await this.updateBeneficiary(bank.id, bank.version, {
        mode,
        contactId,
        fundAccountId,
        validationId: null,
        validationStatus: null,
        validationResult: null,
        validatedAt: null,
      });
    }

    // Razorpay documents penny-drop validation as unavailable in Test Mode.
    if (mode === "TEST") {
      await this.updateBeneficiary(bank.id, bank.version, {
        mode,
        contactId,
        fundAccountId,
        validationId: null,
        validationStatus: "TEST_MODE_UNAVAILABLE",
        validationResult: null,
        validatedAt: null,
      });
      return fundAccountId;
    }

    if (!validationId) {
      const validation = await this.request<Validation>(
        "/fund_accounts/validations",
        {
          method: "POST",
          body: {
            account_number: this.accountNumber(),
            fund_account: { id: fundAccountId },
            amount: 100,
            currency: "INR",
            notes: { bankAccountId: bank.id },
          },
        },
      );
      if (!validation.id)
        throw new Error("RazorpayX validation response has no id");
      validationId = validation.id;
      validationStatus = validation.status ?? "created";
      await this.applyValidation(validation, undefined, bank.id, bank.version);
    } else if (validationStatus !== "completed") {
      await this.applyValidation(
        await this.request<Validation>(
          `/fund_accounts/validations/${encodeURIComponent(validationId)}`,
        ),
      );
    }
    const current = await this.prisma.$queryRaw<
      Array<{ status: string | null }>
    >`
      SELECT validation_status status FROM razorpayx_beneficiaries
      WHERE bank_account_id = ${bank.id}::uuid AND bank_account_version = ${bank.version}
        AND mode = ${mode}`;
    return current[0]?.status === "completed" ? fundAccountId : null;
  }

  private async updateBeneficiary(
    bankId: string,
    version: number,
    value: {
      mode: Mode;
      contactId: string | null;
      fundAccountId: string | null;
      validationId: string | null;
      validationStatus: string | null;
      validationResult: unknown;
      validatedAt: Date | null;
    },
  ) {
    const updated = await this.prisma.$executeRaw`
      INSERT INTO razorpayx_beneficiaries
        (id, bank_account_id, bank_account_version, mode, contact_id, fund_account_id,
         validation_id, validation_status, validation_result, validated_at, updated_at)
      SELECT ${randomUUID()}::uuid, id, version, ${value.mode}, ${value.contactId},
        ${value.fundAccountId}, ${value.validationId}, ${value.validationStatus},
        ${JSON.stringify(value.validationResult)}::jsonb, ${value.validatedAt}, now()
      FROM partner_bank_accounts WHERE id = ${bankId}::uuid AND version = ${version}
        AND status = 'APPROVED' AND is_primary = true
      ON CONFLICT (bank_account_id, bank_account_version, mode) DO UPDATE SET
        contact_id = EXCLUDED.contact_id, fund_account_id = EXCLUDED.fund_account_id,
        validation_id = EXCLUDED.validation_id, validation_status = EXCLUDED.validation_status,
        validation_result = EXCLUDED.validation_result, validated_at = EXCLUDED.validated_at,
        updated_at = now()`;
    if (updated !== 1)
      throw new Error("Bank beneficiary version changed during provider setup");
  }

  private async applyValidation(
    validation: Validation,
    event?: string,
    knownBankId?: string,
    knownBankVersion?: number,
  ): Promise<void> {
    const results = validation.validation_results ?? validation.results;
    const accountStatus = results?.account_status?.toLowerCase();
    const completed =
      (event === "fund_account.validation.completed" ||
        validation.status === "completed") &&
      (accountStatus === "active" || accountStatus === "valid");
    const failed =
      event === "fund_account.validation.failed" ||
      validation.status === "failed" ||
      (validation.status === "completed" && !completed);
    const status = completed
      ? "completed"
      : failed
        ? "failed"
        : (validation.status ?? "created");
    const fundId = validation.fund_account?.id;
    await this.prisma.$executeRaw`
      UPDATE razorpayx_beneficiaries SET
        validation_id = COALESCE(${validation.id ?? null}, validation_id),
        validation_status = ${status}, validation_result = ${JSON.stringify(validation)}::jsonb,
        validated_at = ${completed ? new Date() : null}, updated_at = now()
      WHERE mode = ${this.mode()}
        AND (${knownBankId ?? null}::uuid IS NOT NULL AND bank_account_id = ${knownBankId ?? null}::uuid
          AND bank_account_version = ${knownBankVersion ?? null}
          OR ${validation.id ?? null} IS NOT NULL AND validation_id = ${validation.id ?? null}
          OR ${fundId ?? null} IS NOT NULL AND fund_account_id = ${fundId ?? null})`;
  }

  private async hasFunding(
    amount: bigint,
    batchId?: string,
    client: Prisma.TransactionClient | PrismaService = this.prisma,
  ): Promise<boolean> {
    const balances = await this.request<{
      items?: Array<{
        account_number?: string;
        currency?: string;
        available_amount?: number;
      }>;
    }>("/banking_balances");
    const balance = balances.items?.find(
      (item) =>
        item.account_number === this.accountNumber() && item.currency === "INR",
    );
    if (!balance || !Number.isSafeInteger(balance.available_amount))
      throw new Error("RazorpayX account balance was not returned");
    const reserve = BigInt(
      this.integerConfig("PAYOUT_FUNDING_RESERVE_PAISE", 0, 0, 10_000_000),
    );
    const providerCharges = BigInt(
      this.integerConfig("PAYOUT_PROVIDER_CHARGE_RESERVE_PAISE", 0, 0, 10_000_000),
    );
    const reservations = await client.$queryRaw<Array<{ total: bigint }>>`
      SELECT COALESCE(sum(batch.amount_paise), 0)::bigint total
      FROM payout_attempts attempt
      JOIN settlement_batches batch ON batch.id = attempt.batch_id
      WHERE attempt.provider = ${this.provider()}
        AND attempt.status IN ('CREATED', 'REQUESTING', 'UNKNOWN')
        AND batch.status IN ('PROCESSING', 'UNKNOWN')
        AND (${batchId ?? null}::uuid IS NULL OR batch.id <> ${batchId ?? null}::uuid)`;
    const reserved = reservations[0]?.total ?? 0n;
    const required = amount + reserve + providerCharges + reserved;
    const sufficient = BigInt(balance.available_amount!) >= required;
    if (!sufficient && batchId)
      await client.$executeRaw`INSERT INTO financial_exceptions
        (id, exception_key, category, severity, entity_type, entity_id, details)
        VALUES (${randomUUID()}::uuid, ${`insufficient-funding:${batchId}`},
          'INSUFFICIENT_RAZORPAYX_FUNDING', 'WARNING', 'settlement_batch', ${batchId},
          ${JSON.stringify({
            amountPaise: amount.toString(),
            reservePaise: reserve.toString(),
            providerChargesPaise: providerCharges.toString(),
            reservedPaise: reserved.toString(),
            requiredPaise: required.toString(),
            availablePaise: String(balance.available_amount),
          })}::jsonb)
        ON CONFLICT (exception_key) DO UPDATE SET details = EXCLUDED.details,
          status = 'OPEN', resolved_at = NULL`;
    if (sufficient && batchId)
      await client
        .$executeRaw`UPDATE financial_exceptions SET status = 'RESOLVED',
        resolved_at = now() WHERE exception_key = ${`insufficient-funding:${batchId}`} AND status = 'OPEN'`;
    return sufficient;
  }

  private async prepareAttempt(batchId: string, fundAccountId: string) {
    const minimum = BigInt(
      this.integerConfig("MINIMUM_PAYOUT_PAISE", 100, 1, 10_000_000),
    );
    const dailyLimit = BigInt(
      this.integerConfig(
        "DAILY_PAYOUT_LIMIT_PAISE",
        10_000_000,
        1,
        2_000_000_000,
      ),
    );
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('activ:daily-payout-limit'))`;
      const rows = await tx.$queryRaw<
        Array<{
          id: string;
          amount_paise: bigint;
          payout_limit_paise: bigint | null;
        }>
      >`
        SELECT batch.id, batch.amount_paise, partner.payout_limit_paise
        FROM settlement_batches batch
        JOIN partner_bank_accounts bank ON bank.id = batch.bank_account_id
          AND bank.version = batch.bank_account_version AND bank.status = 'APPROVED'
          AND bank.is_primary = true AND bank.beneficiary_approved_at IS NOT NULL
        JOIN razorpayx_beneficiaries beneficiary ON beneficiary.bank_account_id = bank.id
          AND beneficiary.bank_account_version = bank.version AND beneficiary.mode = ${this.mode()}
          AND beneficiary.fund_account_id = ${fundAccountId}
          AND (${this.mode()} = 'TEST' OR
            (beneficiary.validation_status = 'completed' AND beneficiary.validated_at IS NOT NULL))
        JOIN partners partner ON partner.id = batch.partner_id AND partner.status = 'ACTIVE'
        WHERE batch.id = ${batchId}::uuid AND batch.status = 'READY'
          AND batch.finalized_at IS NOT NULL
          AND batch.provider = ${this.provider()} AND batch.eligibility_at <= now()
          AND partner_bank_payout_eligible(batch.partner_id, bank.id, bank.version)
        FOR UPDATE OF batch SKIP LOCKED`;
      const batch = rows[0];
      if (!batch) return null;
      await tx.$queryRaw`
        SELECT booking.id FROM bookings booking
        JOIN settlement_allocations allocation ON allocation.booking_id = booking.id
        WHERE allocation.batch_id = ${batch.id}::uuid FOR UPDATE OF booking`;
      const gstEvidence = await tx.$queryRaw<
        Array<{ booking_id: string; capture_at: Date | null; financial_snapshot: unknown }>
      >`
        SELECT allocation.booking_id, journal.capture_at, booking.financial_snapshot
        FROM settlement_allocations allocation
        JOIN financial_journal_entries journal ON journal.id = allocation.journal_entry_id
        JOIN bookings booking ON booking.id = allocation.booking_id
        WHERE allocation.batch_id = ${batch.id}::uuid
        ORDER BY allocation.booking_id
      `;
      for (const evidence of gstEvidence) {
        const safety = assessSettlementGstSnapshot(evidence.financial_snapshot, {
          capturedAt: evidence.capture_at,
          historicalCompatibilityCutoffAt: settlementGstCompatibilityCutoff(
            this.config.get<string>("GST_HISTORICAL_COMPATIBILITY_CUTOFF_AT"),
          ),
        });
        if (!safety.eligible) {
          await tx.$executeRaw`
            INSERT INTO financial_exceptions
              (id, exception_key, category, severity, entity_type, entity_id, details)
            VALUES (
              ${randomUUID()}::uuid, ${`gst-settlement:${evidence.booking_id}`},
              ${GST_SETTLEMENT_REVIEW_CATEGORY}, 'CRITICAL', 'booking', ${evidence.booking_id},
              ${JSON.stringify({
                reason: safety.reason ?? GST_SETTLEMENT_REVIEW_REASON,
                code: safety.code,
                bookingId: evidence.booking_id,
              })}::jsonb
            )
            ON CONFLICT (exception_key) DO UPDATE SET
              status = 'OPEN', resolved_at = NULL, details = EXCLUDED.details
          `;
          await tx.$executeRaw`UPDATE settlement_batches SET status = 'HELD',
            hold_reason = ${GST_SETTLEMENT_REVIEW_REASON}, updated_at = now()
            WHERE id = ${batch.id}::uuid AND status = 'READY'`;
          return null;
        }
      }
      const refunds = await tx.$queryRaw<Array<{ exists: boolean }>>`
        SELECT EXISTS(SELECT 1 FROM refunds refund
          JOIN settlement_allocations allocation ON allocation.booking_id = refund.booking_id
          WHERE allocation.batch_id = ${batch.id}::uuid
            AND refund.status IN ('PENDING','PROCESSING','PROCESSED','EXCEPTION_REVIEW')) exists`;
      if (refunds[0]?.exists) {
        await tx.$executeRaw`UPDATE settlement_batches SET status = 'HELD',
          hold_reason = 'REFUND_AFTER_ALLOCATION', updated_at = now()
          WHERE id = ${batch.id}::uuid`;
        return null;
      }
      if (!(await this.hasFunding(batch.amount_paise, batch.id, tx))) {
        await tx.$executeRaw`UPDATE settlement_batches SET status = 'HELD',
          hold_reason = 'INSUFFICIENT_RAZORPAYX_FUNDING', updated_at = now()
          WHERE id = ${batch.id}::uuid`;
        return null;
      }
      const paid = await tx.$queryRaw<Array<{ total: bigint }>>`
        SELECT COALESCE(sum(batch.amount_paise), 0)::bigint total
        FROM payout_attempts attempt
        JOIN settlement_batches batch ON batch.id = attempt.batch_id
        WHERE attempt.provider = ${this.provider()}
          AND attempt.status IN ('CREATED','REQUESTING','UNKNOWN','CONFIRMED','REVERSED')
          AND attempt.created_at >= date_trunc('day', now() AT TIME ZONE 'Asia/Kolkata') AT TIME ZONE 'Asia/Kolkata'`;
      const reason =
        batch.amount_paise < minimum
          ? "BELOW_MINIMUM_PAYOUT"
          : batch.payout_limit_paise !== null &&
              batch.amount_paise > batch.payout_limit_paise
            ? "PARTNER_PAYOUT_LIMIT"
            : (paid[0]?.total ?? 0n) + batch.amount_paise > dailyLimit
              ? "DAILY_PAYOUT_LIMIT"
              : null;
      if (reason) {
        await tx.$executeRaw`UPDATE settlement_batches SET status = 'HELD',
          hold_reason = ${reason}, updated_at = now() WHERE id = ${batch.id}::uuid`;
        return null;
      }
      const attemptId = randomUUID();
      const attemptNumberRows = await tx.$queryRaw<Array<{ next: number }>>`
        SELECT COALESCE(max(attempt_number), 0)::int + 1 next FROM payout_attempts
        WHERE batch_id = ${batch.id}::uuid`;
      const attemptNumber = attemptNumberRows[0]?.next ?? 1;
      const idempotencyKey = `act-${attemptId.replaceAll("-", "")}`;
      await tx.$executeRaw`INSERT INTO payout_attempts
        (id, batch_id, attempt_number, idempotency_key, provider, status)
        VALUES (${attemptId}::uuid, ${batch.id}::uuid, ${attemptNumber},
          ${idempotencyKey}, ${this.provider()}, 'CREATED')`;
      await tx.$executeRaw`UPDATE settlement_batches SET status = 'PROCESSING',
        hold_reason = NULL, updated_at = now() WHERE id = ${batch.id}::uuid`;
      return { id: attemptId, idempotencyKey };
    });
  }

  private async submitRecoverableAttempts(): Promise<void> {
    const rows = await this.prisma.$queryRaw<
      Array<{ id: string; idempotency_key: string }>
    >`
      SELECT attempt.id, attempt.idempotency_key FROM payout_attempts attempt
      JOIN settlement_batches batch ON batch.id = attempt.batch_id
      WHERE attempt.provider = ${this.provider()}
        AND attempt.status IN ('CREATED','REQUESTING','UNKNOWN')
        AND attempt.provider_reference IS NULL
        AND batch.status IN ('PROCESSING','UNKNOWN')
      ORDER BY attempt.created_at LIMIT 20`;
    for (const row of rows)
      await this.submitAttempt({
        id: row.id,
        idempotencyKey: row.idempotency_key,
      });
  }

  private async submitAttempt(attempt: {
    id: string;
    idempotencyKey: string;
  }): Promise<void> {
    // Reconciliation is read-only. Every path that can reach the provider's
    // payout POST must independently enforce the automation safety gate.
    if (!this.enabled()) return;
    const rows = await this.prisma.$queryRaw<
      Array<{
        batch_id: string;
        amount_paise: bigint;
        gross_entitlement_paise: bigint | null;
        tds_paise: bigint | null;
        net_payout_paise: bigint | null;
        currency: string;
        bank_account_id: string;
        bank_account_version: number;
        fund_account_id: string;
      }>
    >`
      UPDATE payout_attempts attempt SET status = 'REQUESTING', updated_at = now()
      FROM settlement_batches batch, partner_bank_accounts bank,
        razorpayx_beneficiaries beneficiary
      WHERE attempt.id = ${attempt.id}::uuid AND attempt.batch_id = batch.id
        AND bank.id = batch.bank_account_id AND bank.version = batch.bank_account_version
        AND bank.status = 'APPROVED' AND bank.is_primary = true
        AND bank.beneficiary_approved_at IS NOT NULL
        AND beneficiary.bank_account_id = bank.id AND beneficiary.bank_account_version = bank.version
        AND beneficiary.mode = ${this.mode()}
        AND beneficiary.fund_account_id IS NOT NULL
        AND (${this.mode()} = 'TEST' OR
          (beneficiary.validation_status = 'completed' AND beneficiary.validated_at IS NOT NULL))
        AND attempt.provider = ${this.provider()}
        AND attempt.status IN ('CREATED','REQUESTING','UNKNOWN')
        AND attempt.provider_reference IS NULL
        AND batch.status IN ('PROCESSING','UNKNOWN')
        AND batch.provider = ${this.provider()}
        AND partner_bank_payout_eligible(batch.partner_id, bank.id, bank.version)
      RETURNING batch.id batch_id, batch.amount_paise, batch.currency,
        batch.bank_account_id, batch.bank_account_version,
        beneficiary.fund_account_id fund_account_id`;
    const row = rows[0];
    if (!row) return;
    const requestBody = {
      account_number: this.accountNumber(),
      fund_account_id: row.fund_account_id,
      amount: Number(row.amount_paise),
      currency: row.currency,
      mode: this.payoutMode(),
      purpose: "payout",
      queue_if_low_balance: false,
      reference_id: row.batch_id,
      narration: "ACTIV Partner Settlement",
      notes: { settlementBatchId: row.batch_id },
    };
    const requestSnapshot = {
      request: requestBody,
      provider: this.provider(),
      providerMode: this.mode(),
      sourceAccount: requestBody.account_number,
      transferMode: requestBody.mode,
      bankAccountId: row.bank_account_id,
      bankAccountVersion: row.bank_account_version,
      idempotencyKey: attempt.idempotencyKey,
    };
    const claimed = await this.prisma.$executeRaw`
      UPDATE payout_attempts SET status = 'REQUESTING',
        provider_payload = jsonb_build_object('requestSnapshot', ${JSON.stringify(requestSnapshot)}::jsonb),
        updated_at = now()
      WHERE id = ${attempt.id}::uuid AND provider = ${this.provider()}
        AND status IN ('CREATED', 'REQUESTING', 'UNKNOWN')
        AND provider_reference IS NULL`;
    if (claimed !== 1) return;
    try {
      const payout = await this.request<Payout>("/payouts", {
        method: "POST",
        idempotencyKey: attempt.idempotencyKey,
        body: requestBody,
      });
      if (!payout.id) throw new Error("RazorpayX payout response has no id");
      await this.prisma
        .$executeRaw`UPDATE payout_attempts SET provider_reference = ${payout.id}
        WHERE id = ${attempt.id}::uuid AND provider_reference IS NULL`;
      await this.applyPayout(
        payout,
        this.dateFromEpoch(payout.created_at) ?? new Date(),
      );
    } catch (error) {
      const uncertain = !(error instanceof RazorpayXError) || error.uncertain;
      await this.prisma.$transaction(async (tx) => {
        const current = await tx.$queryRaw<Array<{ status: string }>>`
          SELECT status FROM payout_attempts WHERE id = ${attempt.id}::uuid FOR UPDATE`;
        if (
          !current[0] ||
          ["CONFIRMED", "REVERSED"].includes(current[0].status)
        )
          return;
        await tx.$executeRaw`UPDATE payout_attempts SET status = ${uncertain ? "UNKNOWN" : "FAILED"},
          error = ${error instanceof Error ? error.message.slice(0, 1000) : "RazorpayX request failed"},
          provider_payload = COALESCE(provider_payload, '{}'::jsonb) ||
            jsonb_build_object('error', ${JSON.stringify(error instanceof RazorpayXError ? error.payload : null)}::jsonb),
          updated_at = now() WHERE id = ${attempt.id}::uuid`;
        await tx.$executeRaw`UPDATE settlement_batches SET status = ${uncertain ? "UNKNOWN" : "FAILED"},
          hold_reason = ${uncertain ? null : "PROVIDER_REJECTED"}, updated_at = now()
          WHERE id = ${row.batch_id}::uuid`;
        if (!uncertain)
          await this.recoverBatchEntitlement(
            tx,
            attempt.id,
            row.batch_id,
            "PROVIDER_REJECTED",
            false,
          );
      });
    }
  }

  private async applyPayout(payout: Payout, eventAt: Date): Promise<void> {
    if (!payout.id || !payout.status) return;
    const rows = await this.prisma.$queryRaw<
      Array<{
        id: string;
        batch_id: string;
        amount_paise: bigint;
        gross_entitlement_paise: bigint | null;
        tds_paise: bigint | null;
        net_payout_paise: bigint | null;
        currency: string;
        partner_id: string;
        fund_account_id: string;
      }>
    >`
      SELECT attempt.id, attempt.batch_id, batch.amount_paise, batch.currency,
        batch.gross_entitlement_paise, batch.tds_paise, batch.net_payout_paise,
        batch.partner_id, beneficiary.fund_account_id fund_account_id
      FROM payout_attempts attempt JOIN settlement_batches batch ON batch.id = attempt.batch_id
      JOIN razorpayx_beneficiaries beneficiary ON beneficiary.bank_account_id = batch.bank_account_id
        AND beneficiary.bank_account_version = batch.bank_account_version
        AND beneficiary.mode = ${this.mode()}
      WHERE attempt.provider = ${this.provider()} AND attempt.provider_reference = ${payout.id}`;
    const attempt = rows[0];
    if (!attempt) {
      const evidenceFingerprint = unknownPayoutEvidenceFingerprint({
        id: payout.id,
        status: payout.status,
        amount: payout.amount ?? 0,
        currency: payout.currency ?? "",
        mode: payout.mode,
        createdAt: payout.created_at,
        referenceId: payout.reference_id,
        notesBookingId: typeof payout.notes?.booking_id === "string" ? payout.notes.booking_id : null,
        utr: payout.utr,
      });
      await this.prisma.$executeRaw`INSERT INTO financial_exceptions
        (id, exception_key, category, severity, entity_type, entity_id, details)
        VALUES (${randomUUID()}::uuid, ${`unknown-payout:${this.provider()}:${payout.id}`},
          'UNKNOWN_PROVIDER_PAYOUT', 'CRITICAL', 'provider_payout', ${payout.id},
          ${JSON.stringify({ status: payout.status, amount: payout.amount, currency: payout.currency,
            providerEvidenceFingerprint: evidenceFingerprint })}::jsonb)
        ON CONFLICT (exception_key) DO UPDATE SET details =
          financial_exceptions.details || EXCLUDED.details ||
          jsonb_build_object('providerEvidenceFingerprint', ${evidenceFingerprint}),
          status = 'OPEN', resolved_at = NULL
          WHERE NOT (financial_exceptions.status = 'RESOLVED' AND
            financial_exceptions.details->'historicalResolution'->>'providerEvidenceFingerprint' = ${evidenceFingerprint})`;
      return;
    }
    if (
      payout.amount !== Number(attempt.amount_paise) ||
      payout.currency !== attempt.currency ||
      payout.fund_account_id !== attempt.fund_account_id
    ) {
      await this.prisma.$executeRaw`INSERT INTO financial_exceptions
        (id, exception_key, category, severity, entity_type, entity_id, details)
        VALUES (${randomUUID()}::uuid, ${`payout-evidence:${attempt.id}`},
          'PAYOUT_EVIDENCE_MISMATCH', 'CRITICAL', 'payout_attempt', ${attempt.id},
          ${JSON.stringify(payout)}::jsonb) ON CONFLICT (exception_key) DO UPDATE
          SET details = EXCLUDED.details, status = 'OPEN', resolved_at = NULL`;
      return;
    }
    await this.prisma.$executeRaw`UPDATE financial_exceptions
      SET status = 'RESOLVED', resolved_at = COALESCE(resolved_at, now())
      WHERE exception_key = ${`unknown-payout:${this.provider()}:${payout.id}`}
        AND status = 'OPEN'`;
    const status = payout.status.toLowerCase();
    await this.prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<
        Array<{ status: string; provider_event_at: Date | null }>
      >`SELECT status, provider_event_at FROM payout_attempts
        WHERE id = ${attempt.id}::uuid FOR UPDATE`;
      const current = locked[0];
      if (!current) return;
      const transition = razorpayXTransition(
        current.status,
        current.provider_event_at,
        status,
        eventAt,
      );
      if (!transition) return;

      if (status === "processed")
        await this.postTerminalLedger(tx, attempt, false);
      if (status === "reversed")
        await this.recoverBatchEntitlement(
          tx,
          attempt.id,
          attempt.batch_id,
          "PAYOUT_REVERSED",
          true,
        );
      if (transition.failed)
        await this.recoverBatchEntitlement(
          tx,
          attempt.id,
          attempt.batch_id,
          "PAYOUT_FAILED",
          false,
        );
      await tx.$executeRaw`UPDATE payout_attempts SET status = ${transition.localStatus},
        provider_status = ${status}, provider_event_at = ${eventAt},
        provider_payload = COALESCE(provider_payload, '{}'::jsonb) ||
          jsonb_build_object('response', ${JSON.stringify(payout)}::jsonb),
        bank_utr = COALESCE(${payout.utr ?? null}, bank_utr),
        error = ${transition.failed || status === "reversed" ? JSON.stringify(payout.status_details ?? payout.error ?? status) : null},
        updated_at = now() WHERE id = ${attempt.id}::uuid`;
      await tx.$executeRaw`UPDATE settlement_batches SET status = ${transition.batchStatus},
        hold_reason = ${transition.failed ? "PROVIDER_REJECTED" : null}, updated_at = now()
        WHERE id = ${attempt.batch_id}::uuid`;
    });
  }

  private async postTerminalLedger(
    tx: Prisma.TransactionClient,
    attempt: {
      id: string;
      batch_id: string;
      amount_paise: bigint;
      gross_entitlement_paise: bigint | null;
      tds_paise: bigint | null;
      net_payout_paise: bigint | null;
      currency: string;
      partner_id: string;
    },
    reversed: boolean,
  ) {
    const allocation = await tx.$queryRaw<
      Array<{ id: string; booking_id: string; venue_id: string; amount_paise: bigint }>
    >`
      SELECT id, booking_id, venue_id, amount_paise FROM settlement_allocations
      WHERE batch_id = ${attempt.batch_id}::uuid ORDER BY created_at, id`;
    if (!allocation[0]) throw new Error("Payout batch has no allocation");
    let tdsRemaining = attempt.tds_paise ?? 0n;
    for (const item of allocation) {
      const source = `${reversed ? "payout-reversed" : "payout-completed"}:${attempt.id}:${item.id}`;
      const existing = await tx.$queryRaw<Array<{ exists: boolean }>>`
        SELECT EXISTS(SELECT 1 FROM financial_journal_entries
          WHERE source_event_key = ${source}) exists`;
      if (existing[0]?.exists) continue;
      const completed = reversed
        ? await tx.$queryRaw<Array<{ exists: boolean }>>`
            SELECT EXISTS(SELECT 1 FROM financial_journal_entries
              WHERE source_event_key IN (
                ${`payout-completed:${attempt.id}:${item.id}`},
                ${`payout-completed:${attempt.id}`}
              )) exists`
        : [{ exists: false }];
      const entryId = randomUUID();
      await tx.$executeRaw`INSERT INTO financial_journal_entries
        (id, source_event_key, event_type, booking_id, venue_id, partner_id,
         currency, occurred_at, discount_funding, tax_treatment, payout_eligible)
        VALUES (${entryId}::uuid, ${source}, ${reversed ? "PAYOUT_REVERSED" : "PAYOUT_COMPLETED"},
          ${item.booking_id}::uuid, ${item.venue_id}::uuid,
          ${attempt.partner_id}::uuid, ${attempt.currency}, now(), 'NONE', 'NOT_APPLICABLE', false)`;
      const itemTds = tdsRemaining > item.amount_paise ? item.amount_paise : tdsRemaining;
      tdsRemaining -= itemTds;
      const itemNet = item.amount_paise - itemTds;
      const postings = reversed && completed[0]?.exists
        ? [
            { account: "COMPLETED_PAYOUT", amount: itemNet },
            ...(itemTds > 0n ? [{ account: "TDS_WITHHOLDING_LIABILITY", amount: itemTds }] : []),
            { account: "REVERSAL", amount: -item.amount_paise },
          ]
        : reversed
          ? [
              { account: "SETTLEMENT_ALLOCATION", amount: item.amount_paise },
              { account: "REVERSAL", amount: -item.amount_paise },
            ]
          : [
              { account: "SETTLEMENT_ALLOCATION", amount: item.amount_paise },
              ...(itemTds > 0n ? [{ account: "TDS_WITHHOLDING_LIABILITY", amount: -itemTds }] : []),
              { account: "COMPLETED_PAYOUT", amount: -itemNet },
            ];
      await this.insertPostings(tx, entryId, attempt.currency, postings);
    }
  }

  private async recoverBatchEntitlement(
    tx: Prisma.TransactionClient,
    attemptId: string,
    batchId: string,
    reason: string,
    reversed: boolean,
  ) {
    const allocations = await tx.$queryRaw<
      Array<{
        id: string;
        booking_id: string;
        venue_id: string;
        amount_paise: bigint;
        partner_id: string;
        currency: string;
        tds_paise: bigint | null;
      }>
    >`
      SELECT allocation.id, allocation.booking_id, allocation.venue_id,
        allocation.amount_paise, batch.partner_id, batch.currency, batch.tds_paise
      FROM settlement_allocations allocation
      JOIN settlement_batches batch ON batch.id = allocation.batch_id
      WHERE allocation.batch_id = ${batchId}::uuid AND allocation.recovered_at IS NULL
      FOR UPDATE OF allocation`;
    const completed =
      reversed &&
      (
        await tx.$queryRaw<Array<{ exists: boolean }>>`
      SELECT EXISTS(SELECT 1 FROM financial_journal_entries
        WHERE source_event_key = ${`payout-completed:${attemptId}`}
           OR source_event_key LIKE ${`payout-completed:${attemptId}:%`}) exists`
      )[0]?.exists;
    let tdsRemaining = allocations[0]?.tds_paise ?? 0n;
    for (const allocation of allocations) {
      const entryId = randomUUID();
      const inserted = await tx.$queryRaw<Array<{ id: string }>>`
        INSERT INTO financial_journal_entries
          (id, source_event_key, event_type, booking_id, venue_id, partner_id,
           currency, occurred_at, discount_funding, tax_treatment, payout_eligible)
        VALUES (${entryId}::uuid, ${`payout-recovery:${attemptId}:${allocation.id}`},
          ${reversed ? "PAYOUT_REVERSED" : "PAYOUT_FAILED"}, ${allocation.booking_id}::uuid,
          ${allocation.venue_id}::uuid, ${allocation.partner_id}::uuid,
          ${allocation.currency}, now(), 'NONE', 'NOT_APPLICABLE', false)
        ON CONFLICT (source_event_key) DO NOTHING RETURNING id`;
      if (inserted[0]) {
        const itemTds = completed && reversed
          ? (tdsRemaining > allocation.amount_paise ? allocation.amount_paise : tdsRemaining)
          : 0n;
        tdsRemaining -= itemTds;
        await this.insertPostings(tx, entryId, allocation.currency, completed && reversed
          ? [
              { account: "COMPLETED_PAYOUT", amount: allocation.amount_paise - itemTds },
              ...(itemTds > 0n ? [{ account: "TDS_WITHHOLDING_LIABILITY", amount: itemTds }] : []),
              { account: "PARTNER_ENTITLEMENT", amount: -allocation.amount_paise },
            ]
          : [
              {
                account: completed ? "COMPLETED_PAYOUT" : "SETTLEMENT_ALLOCATION",
                amount: allocation.amount_paise,
              },
              { account: "PARTNER_ENTITLEMENT", amount: -allocation.amount_paise },
            ]);
      }
      await tx.$executeRaw`UPDATE settlement_allocations SET recovered_at = now(),
        recovery_reason = ${reason}, recovered_by_attempt_id = ${attemptId}::uuid
        WHERE id = ${allocation.id}::uuid AND recovered_at IS NULL`;
    }
  }

  private async insertPostings(
    tx: Prisma.TransactionClient,
    entryId: string,
    currency: string,
    postings: Array<{ account: string; amount: bigint }>,
  ) {
    for (const posting of postings)
      await tx.$executeRaw`INSERT INTO financial_postings
        (id, journal_entry_id, account, amount_paise, currency)
        VALUES (${randomUUID()}::uuid, ${entryId}::uuid, ${posting.account},
          ${posting.amount}, ${currency})`;
  }

  private accountNumber(): string {
    const value = this.config.get<string>("RAZORPAYX_ACCOUNT_NUMBER");
    if (!value) throw new Error("RAZORPAYX_ACCOUNT_NUMBER is required");
    return value;
  }

  private payoutMode(): string {
    const mode = this.config.get<string>("PAYOUT_MODE") ?? "NEFT";
    if (mode !== "NEFT") throw new Error("Only NEFT payouts are implemented");
    return mode;
  }

  private async request<T>(
    path: string,
    options: { method?: string; body?: unknown; idempotencyKey?: string } = {},
  ): Promise<T> {
    const method = (options.method ?? "GET").toUpperCase();
    if (method !== "GET" && method !== "HEAD")
      assertExternalFinancialOperationEnabled(
        this.config.get<string>(EXTERNAL_FINANCIAL_OPERATIONS_ENABLED),
        `RazorpayX ${method} ${path}`,
      );
    const key = this.config.get<string>("RAZORPAYX_KEY_ID");
    const secret = this.config.get<string>("RAZORPAYX_KEY_SECRET");
    if (!key || !secret) throw new Error("RazorpayX credentials are required");
    let response: Response;
    try {
      response = await fetch(`https://api.razorpay.com/v1${path}`, {
        method,
        headers: {
          Authorization: `Basic ${Buffer.from(`${key}:${secret}`).toString("base64")}`,
          "Content-Type": "application/json",
          ...(options.idempotencyKey
            ? { "X-Payout-Idempotency": options.idempotencyKey }
            : {}),
        },
        body:
          options.body === undefined ? undefined : JSON.stringify(options.body),
        signal: AbortSignal.timeout(10_000),
      });
    } catch (error) {
      throw new RazorpayXError(
        error instanceof Error ? error.message : "RazorpayX request failed",
        null,
      );
    }
    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      payload = null;
    }
    if (!response.ok)
      throw new RazorpayXError(
        `RazorpayX request failed with status ${response.status}`,
        response.status,
        payload,
      );
    return payload as T;
  }

  private integerConfig(
    key: string,
    fallback: number,
    minimum: number,
    maximum: number,
  ) {
    const value = Number(this.config.get<string>(key) ?? fallback);
    if (!Number.isInteger(value) || value < minimum || value > maximum)
      throw new Error(
        `${key} must be an integer between ${minimum} and ${maximum}`,
      );
    return value;
  }

  private dateFromEpoch(value: number | undefined): Date | null {
    return Number.isInteger(value) && Number(value) > 0
      ? new Date(Number(value) * 1000)
      : null;
  }
}
