import {
  Injectable,
  Logger,
  Optional,
  OnModuleDestroy,
  OnModuleInit,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { Prisma } from "@prisma/client";
import { randomUUID } from "node:crypto";
import { hostname } from "node:os";
import { PrismaService } from "../database/prisma.service";
import { PaymentsService } from "../payments/payments.service";
import { RazorpayXService } from "../payments/razorpayx.service";
import {
  accountingDateForCapture,
  addWorkingDays,
  closeDeadlineUtc,
  settlementEligibilityAt,
} from "./financial-time";
import { verifyFinancialJournal } from "./financial-event-recovery";
import { calculateNetPayoutPaise, calculateTdsPaise, TDS_RATE_BPS } from "./tds";
import {
  assessSettlementGstSnapshot,
  GST_SETTLEMENT_REVIEW_CATEGORY,
  GST_SETTLEMENT_REVIEW_REASON,
  settlementGstCompatibilityCutoff,
} from "./gst-settlement-safety";

type Job = {
  job_key: string;
  interval_seconds: number;
  claim_token: string;
};
type Event = {
  id: string;
  source_event_key: string;
  event_type: "PAYMENT_CAPTURED" | "REFUND_PROCESSED" | "CANCELLATION_ADJUSTMENT";
  payment_id: string | null;
  refund_id: string | null;
  booking_id: string | null;
  occurred_at: Date;
  claim_token: string;
};

type JournalWriteResult = { complete: boolean; pendingReason?: string };

type PaymentEvidence = {
  payment_id: string;
  booking_id: string;
  amount_paise: bigint;
  currency: string | null;
  captured_at: Date;
  financial_snapshot: unknown;
  venue_id: string;
  partner_id: string;
};

type Posting = { account: string; amount: bigint };

@Injectable()
export class FinancialWorkerService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(FinancialWorkerService.name);
  private readonly workerId = `${hostname()}:${process.pid}:${randomUUID()}`;
  private readonly concurrency: number;
  private timer?: NodeJS.Timeout;
  private heartbeatTimer?: NodeJS.Timeout;
  private polling?: Promise<void>;
  private heartbeatInFlight?: Promise<void>;
  private active = 0;
  private stopping = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly payments: PaymentsService,
    private readonly config: ConfigService,
    @Optional() private readonly razorpayX?: RazorpayXService,
  ) {
    this.concurrency = this.integerConfig(
      "FINANCIAL_WORKER_CONCURRENCY",
      5,
      1,
      20,
    );
  }

  async onModuleInit(): Promise<void> {
    await this.scheduleHeartbeat(true);
    this.timer = setInterval(() => void this.scheduleTick(), 5_000);
    this.heartbeatTimer = setInterval(
      () => void this.scheduleHeartbeat(false),
      15_000,
    );
    await this.scheduleTick();
  }

  async onModuleDestroy(): Promise<void> {
    this.stopping = true;
    if (this.timer) clearInterval(this.timer);
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    const deadline = Date.now() + 30_000;
    while ((this.active > 0 || this.polling) && Date.now() < deadline)
      await new Promise((resolve) => setTimeout(resolve, 50));
    if (this.active > 0)
      this.logger.warn(
        `${this.active} financial job(s) still active after drain timeout; leases will expire for safe recovery`,
      );
  }

  private scheduleTick(): Promise<void> {
    if (this.stopping) return Promise.resolve();
    if (this.polling) return this.polling;
    const polling = this.tick()
      .catch((error) =>
        this.logger.error("Financial worker poll failed", error),
      )
      .finally(() => {
        if (this.polling === polling) this.polling = undefined;
      });
    this.polling = polling;
    return polling;
  }

  private async tick(): Promise<void> {
    while (!this.stopping && this.active < this.concurrency) {
      const job = await this.claimJob().catch((error) => {
        this.logger.error("Unable to claim a financial job", error);
        return null;
      });
      if (!job) break;
      if (this.stopping) {
        await this.releaseUnstartedJob(job);
        break;
      }
      this.active += 1;
      void this.run(job)
        .catch((error) =>
          this.logger.error(
            `Unable to persist completion of financial job ${job.job_key}`,
            error,
          ),
        )
        .finally(() => {
          this.active -= 1;
        });
    }
  }

  private async releaseUnstartedJob(job: Job): Promise<void> {
    try {
      await this.prisma.$executeRaw`
        UPDATE financial_worker_jobs SET status = 'READY',
          attempt_count = GREATEST(0, attempt_count - 1),
          lease_expires_at = NULL, claim_token = NULL, claimed_by = NULL
        WHERE job_key = ${job.job_key} AND claim_token = ${job.claim_token}::uuid
          AND claimed_by = ${this.workerId} AND status = 'PROCESSING'
      `;
    } catch (error) {
      this.logger.error(
        `Unable to release unstarted financial job ${job.job_key}; its lease will expire`,
        error,
      );
    }
  }

  private async claimJob(): Promise<Job | null> {
    const claimToken = randomUUID();
    const rows = await this.prisma.$queryRaw<Job[]>`
      WITH candidate AS (
        SELECT job_key FROM financial_worker_jobs
        WHERE next_run_at <= now()
          AND (status IN ('READY', 'FAILED') OR lease_expires_at < now())
        ORDER BY next_run_at, job_key
        FOR UPDATE SKIP LOCKED LIMIT 1
      )
      UPDATE financial_worker_jobs j
      SET status = 'PROCESSING', lease_expires_at = now() + interval '5 minutes',
          claim_token = ${claimToken}::uuid, claimed_by = ${this.workerId},
          last_started_at = now(), attempt_count = attempt_count + 1
      FROM candidate c WHERE j.job_key = c.job_key
      RETURNING j.job_key, j.interval_seconds, j.claim_token
    `;
    return rows[0] ?? null;
  }

  private async run(job: Job): Promise<void> {
    const renewal = setInterval(() => void this.renewJobLease(job), 60_000);
    renewal.unref();
    try {
      await this.handle(job.job_key);
      const finalized = await this.prisma.$executeRaw`
        UPDATE financial_worker_jobs SET status = 'READY', attempt_count = 0,
          lease_expires_at = NULL, claim_token = NULL, claimed_by = NULL,
          last_error = NULL, last_succeeded_at = now(),
          next_run_at = now() + (${job.interval_seconds} * interval '1 second')
        WHERE job_key = ${job.job_key} AND claim_token = ${job.claim_token}::uuid
          AND status = 'PROCESSING' AND lease_expires_at > now()
      `;
      if (finalized === 0)
        this.logger.warn(`Lost ownership before finalizing ${job.job_key}`);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.error(`Financial job ${job.job_key} failed: ${message}`);
      await this.prisma.$executeRaw`
        UPDATE financial_worker_jobs SET status = 'FAILED', lease_expires_at = NULL,
          claim_token = NULL, claimed_by = NULL,
          last_error = ${message.slice(0, 2000)},
          next_run_at = now() + (LEAST(900, GREATEST(10, power(2, LEAST(attempt_count, 9))::int)) * interval '1 second')
        WHERE job_key = ${job.job_key} AND claim_token = ${job.claim_token}::uuid
          AND status = 'PROCESSING' AND lease_expires_at > now()
      `;
    } finally {
      clearInterval(renewal);
    }
  }

  private async renewJobLease(job: Job): Promise<void> {
    try {
      const renewed = await this.prisma.$executeRaw`
        UPDATE financial_worker_jobs
        SET lease_expires_at = now() + interval '5 minutes'
        WHERE job_key = ${job.job_key} AND claim_token = ${job.claim_token}::uuid
          AND claimed_by = ${this.workerId} AND status = 'PROCESSING'
          AND lease_expires_at > now()`;
      if (renewed === 0)
        this.logger.warn(`Unable to renew ownership of ${job.job_key}`);
    } catch (error) {
      this.logger.error(`Lease renewal failed for ${job.job_key}`, error);
    }
  }

  private async handle(job: string): Promise<void> {
    switch (job) {
      case "financial-ledger-posting":
        return this.postLedgerEvents();
      case "payment-reconciliation":
        return this.payments.syncPendingRazorpayPayments();
      case "webhook-recovery":
        return this.payments.recoverWebhookEvents();
      case "refund-processing":
        return this.payments.processPendingRefunds();
      case "refund-reconciliation":
        return this.monitorRefunds();
      case "venue-daily-close":
        return this.closeVenues();
      case "settlement-eligibility":
        return this.monitorEligibility();
      case "settlement-batch-generation":
        return this.generateSettlementBatches();
      case "payout-execution":
        return this.executePayouts();
      case "payout-reconciliation":
        return this.reconcilePayouts();
      case "financial-exception-monitoring":
        return this.monitorExceptions();
      default:
        throw new Error(`Unknown financial job ${job}`);
    }
  }

  private async postLedgerEvents(): Promise<void> {
    for (let count = 0; count < 50; count += 1) {
      const claimToken = randomUUID();
      const event = await this.prisma.$transaction(async (tx) => {
        const rows = await tx.$queryRaw<Event[]>`
          WITH candidate AS (
            SELECT id FROM financial_events
            WHERE next_attempt_at <= now()
              AND attempt_count < 10
              AND COALESCE(last_error, '') NOT LIKE 'APPROVAL_BLOCKED:%'
              AND (status IN ('PENDING', 'FAILED') OR lease_expires_at < now())
            ORDER BY occurred_at, id FOR UPDATE SKIP LOCKED LIMIT 1
          )
          UPDATE financial_events e SET status = 'PROCESSING',
            lease_expires_at = now() + interval '2 minutes',
            claim_token = ${claimToken}::uuid, attempt_count = attempt_count + 1
          FROM candidate c WHERE e.id = c.id RETURNING e.*
        `;
        return rows[0] ?? null;
      });
      if (!event) return;
      try {
        await this.prisma.$transaction(async (tx) => {
          const owned = await tx.$queryRaw<Array<{ id: string }>>`
            SELECT id FROM financial_events WHERE id = ${event.id}::uuid
              AND claim_token = ${event.claim_token}::uuid AND status = 'PROCESSING'
              AND lease_expires_at > now() FOR UPDATE`;
          if (!owned[0]) return;
          const verification = await verifyFinancialJournal(tx, event);
          if (verification.valid) {
            await tx.$executeRaw`UPDATE financial_events SET status = 'PROCESSED',
              processed_at = COALESCE(processed_at, now()), lease_expires_at = NULL,
              claim_token = NULL, last_error = NULL
              WHERE id = ${event.id}::uuid AND claim_token = ${event.claim_token}::uuid`;
            await tx.$executeRaw`UPDATE financial_exceptions
              SET status = 'RESOLVED', resolved_at = COALESCE(resolved_at, now()),
                  details = details || jsonb_build_object('resolvedBy', 'financial-worker',
                    'resolvedAt', now())
              WHERE exception_key = ${`exhausted-event:${event.id}`}
                AND status <> 'RESOLVED'`;
            return;
          }
          if (verification.exists) {
            await tx.$executeRaw`INSERT INTO financial_exceptions
              (id, exception_key, category, severity, entity_type, entity_id, details)
              VALUES (${randomUUID()}::uuid, ${`journal-inconsistent:${event.id}`},
                'FINANCIAL_EVENT_JOURNAL_INCONSISTENT', 'CRITICAL', 'financial_event',
                ${event.id}, ${JSON.stringify({ sourceEventKey: event.source_event_key,
                  reason: verification.reason })}::jsonb)
              ON CONFLICT (exception_key) DO UPDATE SET
                details = EXCLUDED.details, status = 'OPEN', resolved_at = NULL`;
            await tx.$executeRaw`UPDATE financial_events SET status = 'FAILED',
              lease_expires_at = NULL, claim_token = NULL,
              last_error = ${`JOURNAL_INCONSISTENT:${verification.reason ?? "unknown"}`},
              next_attempt_at = now() + interval '15 minutes'
              WHERE id = ${event.id}::uuid AND claim_token = ${event.claim_token}::uuid`;
            return;
          }
          const result = await this.writeJournal(tx, event);
          if (result.complete) {
            const completed = await verifyFinancialJournal(tx, event);
            if (!completed.valid)
              throw new Error(`Journal write failed verification: ${completed.reason}`);
            await tx.$executeRaw`UPDATE financial_events SET status = 'PROCESSED',
              processed_at = now(), lease_expires_at = NULL, claim_token = NULL,
              last_error = NULL WHERE id = ${event.id}::uuid
                AND claim_token = ${event.claim_token}::uuid`;
          } else
            await tx.$executeRaw`UPDATE financial_events SET status = 'PENDING',
              processed_at = NULL, lease_expires_at = NULL, claim_token = NULL,
              attempt_count = GREATEST(attempt_count - 1, 0),
              last_error = ${`APPROVAL_BLOCKED:${result.pendingReason ?? "Financial accounting components remain pending"}`},
              next_attempt_at = now() + interval '365 days'
              WHERE id = ${event.id}::uuid AND claim_token = ${event.claim_token}::uuid`;
          if (result.complete)
            await tx.$executeRaw`UPDATE financial_exceptions
              SET status = 'RESOLVED', resolved_at = COALESCE(resolved_at, now()),
                  details = details || jsonb_build_object('resolvedBy', 'financial-worker',
                    'resolvedAt', now())
              WHERE exception_key = ${`exhausted-event:${event.id}`}
                AND status <> 'RESOLVED'`;
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        await this.prisma
          .$executeRaw`UPDATE financial_events SET status = 'FAILED',
          lease_expires_at = NULL, claim_token = NULL, last_error = ${message.slice(0, 2000)},
          next_attempt_at = now() + (LEAST(900, power(2, LEAST(attempt_count, 9))::int) * interval '1 second')
          WHERE id = ${event.id}::uuid AND claim_token = ${event.claim_token}::uuid
            AND status = 'PROCESSING' AND lease_expires_at > now()`;
      }
    }
  }

  private async writeJournal(
    tx: Prisma.TransactionClient,
    event: Event,
  ): Promise<JournalWriteResult> {
    if (event.event_type === "PAYMENT_CAPTURED")
      return this.writeCaptureJournal(tx, event).then(() => ({ complete: true }));
    if (event.event_type === "REFUND_PROCESSED")
      return this.writeRefundJournal(tx, event).then(() => ({ complete: true }));
    if (event.event_type === "CANCELLATION_ADJUSTMENT")
      return this.writeCancellationAdjustmentJournal(tx, event);
    throw new Error(`Unsupported financial event ${event.event_type}`);
  }

  private async writeCancellationAdjustmentJournal(
    tx: Prisma.TransactionClient,
    event: Event,
  ): Promise<JournalWriteResult> {
    const bookingId = event.booking_id;
    const paymentId = event.payment_id;
    if (!bookingId || !paymentId)
      throw new Error("Cancellation adjustment evidence is incomplete");

    const accountingEnabled = this.booleanConfig(
      "CANCELLATION_ACCOUNTING_ENABLED",
      false,
    );
    if (!accountingEnabled) {
      await this.recordCancellationAccountingException(
        tx,
        bookingId,
        "CANCELLATION_ACCOUNTING_PENDING_APPROVAL",
        "Cancellation accounting is disabled until statutory approval",
      );
      return {
        complete: false,
        pendingReason: "Cancellation accounting approval is pending",
      };
    }

    const rows = await tx.$queryRaw<
      Array<{
        venue_id: string;
        partner_id: string;
        currency: string;
        capture_entry_id: string;
        financial_snapshot: unknown;
      }>
    >`
      SELECT v.id venue_id, v.partner_id, p.currency,
        capture.id capture_entry_id, b.financial_snapshot
      FROM bookings b
      JOIN payments p ON p.id = ${paymentId}::uuid AND p.booking_id = b.id
      JOIN slots s ON s.id = b.slot_id
      JOIN facilities f ON f.id = s.facility_id
      JOIN venues v ON v.id = f.venue_id
      JOIN financial_journal_entries capture
        ON capture.payment_id = p.id AND capture.event_type = 'PAYMENT_CAPTURED'
      WHERE b.id = ${bookingId}::uuid
      ORDER BY capture.created_at, capture.id
      LIMIT 1
    `;
    const row = rows[0];
    if (!row) throw new Error("Original capture journal is missing");
    const snapshot = this.readSnapshot(row.financial_snapshot);
    const commission = BigInt(snapshot.financial.partnerCommission.amountPaise);
    const entitlement = BigInt(
      snapshot.financial.partnerEntitlementPaise ??
        snapshot.financial.partnerNetBasePaise ??
        snapshot.financial.netSlotAmountPaise,
    );
    const commissionGst = BigInt(
      snapshot.gst?.partnerCommission?.totalPaise ?? 0,
    );
    const platformFunding = BigInt(
      snapshot.financial.platformFundedDiscountPaise ?? 0,
    );

    const settlementState = await tx.$queryRaw<Array<{ allocations: bigint; payouts: bigint }>>`
      SELECT
        (SELECT count(*) FROM settlement_allocations WHERE booking_id = ${bookingId}::uuid) allocations,
        (SELECT count(*) FROM payout_attempts pa
          JOIN settlement_batches sb ON sb.id = pa.batch_id
          JOIN settlement_allocations sa ON sa.batch_id = sb.id
          WHERE sa.booking_id = ${bookingId}::uuid) payouts
    `;
    if ((settlementState[0]?.allocations ?? 0n) > 0n || (settlementState[0]?.payouts ?? 0n) > 0n)
      throw new Error("Cancellation adjustment blocked by existing settlement or payout links");

    const capturePostings = await tx.$queryRaw<
      Array<{ account: string; amount_paise: bigint }>
    >`
      SELECT account, COALESCE(sum(amount_paise), 0)::bigint amount_paise
      FROM financial_postings
      WHERE journal_entry_id = ${row.capture_entry_id}::uuid
      GROUP BY account
    `;
    const captured = new Map(
      capturePostings.map((posting) => [posting.account, posting.amount_paise]),
    );
    const expected = new Map<string, bigint>([
      ["PARTNER_ENTITLEMENT", -entitlement],
      ["PARTNER_COMMISSION", -commission],
      ["GST_ON_PARTNER_COMMISSION", commissionGst],
    ]);
    if (platformFunding > 0n)
      expected.set("PLATFORM_DISCOUNT_FUNDING", platformFunding);
    for (const [account, amount] of expected) {
      if ((captured.get(account) ?? 0n) !== amount)
        throw new Error(`Original capture posting mismatch for ${account}`);
    }

    const partnerPostings: Posting[] = [];
    if (entitlement > 0n)
      partnerPostings.push(
        { account: "PARTNER_GROSS", amount: -entitlement },
        { account: "PARTNER_ENTITLEMENT", amount: entitlement },
      );
    if (commission > 0n)
      partnerPostings.push(
        { account: "PARTNER_GROSS", amount: -commission },
        { account: "PARTNER_COMMISSION", amount: commission },
      );
    const writeComponent = async (
      component: string,
      componentPostings: Posting[],
      taxTreatment: string,
    ): Promise<boolean> => {
      if (componentPostings.length === 0) return true;
      const source = `${event.source_event_key}:${component}`;
      const existing = await tx.$queryRaw<Array<{ exists: boolean }>>`
        SELECT EXISTS(SELECT 1 FROM financial_journal_entries
          WHERE source_event_key = ${source}) AS exists`;
      if (existing[0]?.exists) return true;
      const entryId = randomUUID();
      await tx.$executeRaw`
        INSERT INTO financial_journal_entries
          (id, source_event_key, event_type, booking_id, payment_id, venue_id,
           partner_id, currency, occurred_at, capture_at, discount_funding,
           tax_treatment, payout_eligible, exception_reason, policy_snapshot)
        VALUES (${entryId}::uuid, ${source}, 'CANCELLATION_ADJUSTMENT',
          ${bookingId}::uuid, ${paymentId}::uuid, ${row.venue_id}::uuid,
          ${row.partner_id}::uuid, ${row.currency}, ${event.occurred_at}, NULL,
          ${snapshot.financial.discountFunding}, ${taxTreatment}, false, NULL,
          ${JSON.stringify({
            sourceCaptureJournalId: row.capture_entry_id,
            cancellationAccountingVersion: "v2",
            component,
            frozen: true,
          })}::jsonb)
      `;
      await this.insertPostings(tx, entryId, row.currency, componentPostings);
      return true;
    };

    const partnerComponent = await writeComponent(
      "partner-reversal",
      partnerPostings,
      "CANCELLATION_PARTNER_REVERSAL",
    );
    let gstComponent = commissionGst === 0n;
    if (commissionGst > 0n && this.booleanConfig("CANCELLATION_GST_REVERSAL_ENABLED", false))
      gstComponent = await writeComponent(
        "commission-gst-reversal",
        [
          { account: "PARTNER_GROSS", amount: commissionGst },
          { account: "GST_ON_PARTNER_COMMISSION", amount: -commissionGst },
        ],
        "GST_REVERSAL",
      );
    else if (commissionGst > 0n) {
      await this.recordCancellationAccountingException(
        tx,
        bookingId,
        "CANCELLATION_GST_PENDING_APPROVAL",
        "Commission GST reversal requires statutory approval",
      );
      gstComponent = false;
    }

    let subsidyComponent = platformFunding === 0n;
    if (platformFunding > 0n && this.booleanConfig("CANCELLATION_PLATFORM_SUBSIDY_REVERSAL_ENABLED", false))
      subsidyComponent = await writeComponent(
        "platform-subsidy-reversal",
        [
          { account: "PLATFORM_DISCOUNT_FUNDING", amount: -platformFunding },
          { account: "RECOVERY_ADJUSTMENT", amount: platformFunding },
        ],
        "PLATFORM_SUBSIDY_REVERSAL",
      );
    else if (platformFunding > 0n) {
      await this.recordCancellationAccountingException(
        tx,
        bookingId,
        "CANCELLATION_PLATFORM_SUBSIDY_PENDING_APPROVAL",
        "Platform subsidy reversal mapping requires finance approval",
      );
      subsidyComponent = false;
    }
    return {
      complete: partnerComponent && gstComponent && subsidyComponent,
      pendingReason: !gstComponent
        ? "Commission GST reversal requires statutory approval"
        : !subsidyComponent
          ? "Platform subsidy reversal requires finance approval"
          : undefined,
    };
  }

  private async recordCancellationAccountingException(
    tx: Prisma.TransactionClient,
    bookingId: string,
    category: string,
    reason: string,
  ): Promise<void> {
    await tx.$executeRaw`
      INSERT INTO financial_exceptions
        (id, exception_key, category, severity, entity_type, entity_id, details)
      VALUES (
        ${randomUUID()}::uuid,
        ${`${category.toLowerCase()}:${bookingId}`},
        ${category}, 'WARNING', 'booking', ${bookingId},
        ${JSON.stringify({ bookingId, reason })}::jsonb
      )
      ON CONFLICT (exception_key) DO UPDATE SET
        details = EXCLUDED.details, status = 'OPEN', resolved_at = NULL
    `;
  }

  private async writeCaptureJournal(
    tx: Prisma.TransactionClient,
    event: Event,
  ): Promise<void> {
    const rows = await tx.$queryRaw<PaymentEvidence[]>`
      SELECT p.id payment_id, p.booking_id, p.amount_paise, p.currency, p.captured_at,
        b.financial_snapshot, v.id venue_id, v.partner_id
      FROM payments p JOIN bookings b ON b.id = p.booking_id
      JOIN slots s ON s.id = b.slot_id JOIN facilities f ON f.id = s.facility_id
      JOIN venues v ON v.id = f.venue_id
      WHERE p.id = ${event.payment_id}::uuid AND p.captured_at IS NOT NULL
        AND p.status IN ('CAPTURED', 'REFUND_PENDING', 'PARTIALLY_REFUNDED', 'REFUNDED')
    `;
    const row = rows[0];
    if (!row) throw new Error("Captured payment evidence is missing");
    const snapshot = this.readSnapshot(row.financial_snapshot);
    if (BigInt(snapshot.total) !== row.amount_paise)
      throw new Error("Booking snapshot and captured payment amount differ");
    const partnerBase = BigInt(
      snapshot.financial.partnerNetBasePaise ??
        snapshot.financial.netSlotAmountPaise,
    );
    const platformFunding = BigInt(
      snapshot.financial.platformFundedDiscountPaise ?? 0,
    );
    const fee = BigInt(snapshot.financial.customerPlatformFee.amountPaise);
    const commission = BigInt(snapshot.financial.partnerCommission.amountPaise);
    const commissionGst = BigInt(
      snapshot.gst?.partnerCommission?.totalPaise ?? 0,
    );
    const platformFeeGst = BigInt(
      snapshot.gst?.customerPlatformFee?.totalPaise ?? 0,
    );
    const classificationResolved =
      ["NONE", "PLATFORM", "PARTNER", "SHARED"].includes(
        snapshot.financial.discountFunding,
      ) &&
      (snapshot.schemaVersion === 2
        ? snapshot.tax === 0
        : snapshot.schemaVersion === 3 &&
          snapshot.gst?.enabled === true &&
          snapshot.gst.rateBps === 1_800 &&
          snapshot.tax === Number(commissionGst + platformFeeGst));
    const entitlement = BigInt(
      snapshot.financial.partnerEntitlementPaise ??
        (partnerBase >= commission + commissionGst
          ? partnerBase - commission - commissionGst
          : 0n),
    );
    const eligible = classificationResolved && partnerBase >= commission;
    const entryId = randomUUID();
    await tx.$executeRaw`
      INSERT INTO financial_journal_entries
        (id, source_event_key, event_type, booking_id, payment_id, venue_id, partner_id,
         currency, occurred_at, capture_at, discount_funding, tax_treatment,
         payout_eligible, exception_reason, policy_snapshot)
      VALUES (${entryId}::uuid, ${event.source_event_key}, 'PAYMENT_CAPTURED',
        ${row.booking_id}::uuid, ${row.payment_id}::uuid, ${row.venue_id}::uuid,
        ${row.partner_id}::uuid, ${row.currency ?? "INR"}, ${event.occurred_at},
        ${row.captured_at}, ${snapshot.financial.discountFunding},
        ${snapshot.schemaVersion === 3 && snapshot.gst?.enabled === true
          ? "GST_APPLIED"
          : "NOT_APPLICABLE"},
        ${eligible}, ${eligible ? null : "Unresolved discount funding or negative entitlement"},
        ${JSON.stringify(row.financial_snapshot)}::jsonb)
    `;
    const postings: Posting[] = [
      { account: "CUSTOMER_COLLECTION", amount: row.amount_paise },
      { account: "CUSTOMER_PLATFORM_FEE", amount: -fee },
      ...(platformFeeGst > 0n
        ? [{ account: "GST_ON_PLATFORM_FEE", amount: -platformFeeGst }]
        : []),
      { account: "PARTNER_GROSS", amount: -partnerBase },
    ];
    if (platformFunding > 0n)
      postings.push({
        account: "PLATFORM_DISCOUNT_FUNDING",
        amount: platformFunding,
      });
    if (commission > 0n && commission <= partnerBase)
      postings.push(
        { account: "PARTNER_GROSS", amount: commission },
        { account: "PARTNER_COMMISSION", amount: -commission },
      );
    else if (commission > 0n)
      postings.push(
        { account: "RECOVERY_ADJUSTMENT", amount: commission },
        { account: "PARTNER_COMMISSION", amount: -commission },
      );
    if (commissionGst > 0n)
      postings.push(
        { account: "PARTNER_GROSS", amount: -commissionGst },
        { account: "GST_ON_PARTNER_COMMISSION", amount: commissionGst },
      );
    if (entitlement > 0n)
      postings.push(
        { account: "PARTNER_GROSS", amount: entitlement },
        { account: "PARTNER_ENTITLEMENT", amount: -entitlement },
      );
    await this.insertPostings(tx, entryId, row.currency ?? "INR", postings);
  }

  private async writeRefundJournal(
    tx: Prisma.TransactionClient,
    event: Event,
  ): Promise<void> {
    const rows = await tx.$queryRaw<
      Array<{
        refund_id: string;
        booking_id: string;
        payment_id: string;
        amount_paise: bigint;
        currency: string | null;
        venue_id: string;
        partner_id: string;
      }>
    >`
      SELECT r.id refund_id, r.booking_id, r.payment_id, r.amount_paise, p.currency,
        v.id venue_id, v.partner_id
      FROM refunds r JOIN payments p ON p.id = r.payment_id
      JOIN bookings b ON b.id = r.booking_id JOIN slots s ON s.id = b.slot_id
      JOIN facilities f ON f.id = s.facility_id JOIN venues v ON v.id = f.venue_id
      WHERE r.id = ${event.refund_id}::uuid AND r.status = 'PROCESSED'
    `;
    const row = rows[0];
    if (!row) throw new Error("Processed refund evidence is missing");
    const entryId = randomUUID();
    await tx.$executeRaw`
      INSERT INTO financial_journal_entries
        (id, source_event_key, event_type, booking_id, payment_id, refund_id,
         venue_id, partner_id, currency, occurred_at, discount_funding,
         tax_treatment, payout_eligible, exception_reason)
      VALUES (${entryId}::uuid, ${event.source_event_key}, 'REFUND_PROCESSED',
        ${row.booking_id}::uuid, ${row.payment_id}::uuid, ${row.refund_id}::uuid,
        ${row.venue_id}::uuid, ${row.partner_id}::uuid, ${row.currency ?? "INR"},
        ${event.occurred_at}, 'UNCLASSIFIED', 'UNCLASSIFIED', false,
        ${`Refund entitlement policy ${this.refundPolicy()} requires manual reconciliation`})
    `;
    await this.insertPostings(tx, entryId, row.currency ?? "INR", [
      { account: "CUSTOMER_COLLECTION", amount: -row.amount_paise },
      { account: "REFUND_ADJUSTMENT", amount: row.amount_paise },
    ]);
  }

  private async insertPostings(
    tx: Prisma.TransactionClient,
    entryId: string,
    currency: string,
    postings: Posting[],
  ): Promise<void> {
    const total = postings.reduce((sum, posting) => sum + posting.amount, 0n);
    if (total !== 0n) throw new Error(`Unbalanced posting plan: ${total}`);
    for (const posting of postings) {
      if (posting.amount === 0n) continue;
      await tx.$executeRaw`INSERT INTO financial_postings
        (id, journal_entry_id, account, amount_paise, currency)
        VALUES (${randomUUID()}::uuid, ${entryId}::uuid, ${posting.account},
          ${posting.amount}, ${currency})`;
    }
  }

  private async closeVenues(): Promise<void> {
    const rows = await this.prisma.$queryRaw<
      Array<{
        id: string;
        venue_id: string;
        currency: string;
        occurred_at: Date;
        cutoff_minutes: number;
        gross_paise: bigint;
        entitlement_paise: bigint;
      }>
    >`
      SELECT j.id, j.venue_id, j.currency, j.occurred_at,
        v.financial_cutoff_minutes cutoff_minutes,
        COALESCE(sum(p.amount_paise) FILTER (WHERE p.account = 'CUSTOMER_COLLECTION'), 0)::bigint gross_paise,
        -COALESCE(sum(p.amount_paise) FILTER (WHERE p.account = 'PARTNER_ENTITLEMENT'), 0)::bigint entitlement_paise
      FROM financial_journal_entries j JOIN venues v ON v.id = j.venue_id
      JOIN financial_postings p ON p.journal_entry_id = j.id
      LEFT JOIN venue_financial_closing_entries ce ON ce.journal_entry_id = j.id
      WHERE ce.journal_entry_id IS NULL
      GROUP BY j.id, v.financial_cutoff_minutes ORDER BY j.occurred_at LIMIT 500
    `;
    const due = rows.filter((row) => {
      const date = accountingDateForCapture(
        row.occurred_at,
        row.cutoff_minutes,
      );
      return closeDeadlineUtc(date, row.cutoff_minutes) <= new Date();
    });
    const groups = new Map<string, typeof due>();
    for (const row of due) {
      const date = accountingDateForCapture(
        row.occurred_at,
        row.cutoff_minutes,
      );
      const key = `${row.venue_id}|${date}|${row.currency}`;
      groups.set(key, [...(groups.get(key) ?? []), row]);
    }
    for (const [key, entries] of groups)
      await this.prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`venue-close:${key}`}))`;
        const [venueId, date, currency] = key.split("|");
        const versions = await tx.$queryRaw<Array<{ version: number }>>`
        SELECT COALESCE(max(version), 0)::int version FROM venue_financial_closings
        WHERE venue_id = ${venueId}::uuid AND accounting_date = ${date}::date
          AND currency = ${currency}`;
        const version = (versions[0]?.version ?? 0) + 1;
        const closingId = randomUUID();
        const gross = entries.reduce((sum, row) => sum + row.gross_paise, 0n);
        const entitlement = entries.reduce(
          (sum, row) => sum + row.entitlement_paise,
          0n,
        );
        await tx.$executeRaw`INSERT INTO venue_financial_closings
        (id, venue_id, accounting_date, version, cutoff_minutes, currency,
         gross_paise, net_entitlement_paise, is_adjustment)
        VALUES (${closingId}::uuid, ${venueId}::uuid, ${date}::date, ${version},
          ${entries[0].cutoff_minutes}, ${currency}, ${gross}, ${entitlement}, ${version > 1})`;
        let insertedCount = 0;
        for (const entry of entries)
          insertedCount += await tx.$executeRaw`
        INSERT INTO venue_financial_closing_entries (closing_id, journal_entry_id)
        VALUES (${closingId}::uuid, ${entry.id}::uuid) ON CONFLICT (journal_entry_id) DO NOTHING`;
        if (insertedCount === 0) {
          await tx.$executeRaw`DELETE FROM venue_financial_closings WHERE id = ${closingId}::uuid`;
          return;
        }
        await tx.$executeRaw`
        UPDATE venue_financial_closings c SET
          gross_paise = totals.gross,
          net_entitlement_paise = totals.entitlement
        FROM (
          SELECT COALESCE(sum(p.amount_paise) FILTER (WHERE p.account = 'CUSTOMER_COLLECTION'), 0)::bigint gross,
            -COALESCE(sum(p.amount_paise) FILTER (WHERE p.account = 'PARTNER_ENTITLEMENT'), 0)::bigint entitlement
          FROM venue_financial_closing_entries ce
          JOIN financial_postings p ON p.journal_entry_id = ce.journal_entry_id
          WHERE ce.closing_id = ${closingId}::uuid
        ) totals WHERE c.id = ${closingId}::uuid`;
      });
  }

  private async generateSettlementBatches(): Promise<void> {
    await this.finalizeDueSettlementBatches();
    const holidayRows = await this.prisma.$queryRaw<
      Array<{ holiday_date: Date }>
    >`
      SELECT holiday_date FROM banking_holidays`;
    const holidays = new Set(
      holidayRows.map((row) => row.holiday_date.toISOString().slice(0, 10)),
    );
    const workingDays = this.integerConfig("SETTLEMENT_WORKING_DAYS", 2, 0, 10);
    const configuredProvider =
      this.config.get<string>("SETTLEMENT_PROVIDER") ?? "DISABLED";
    const provider =
      configuredProvider === "RAZORPAYX"
        ? `RAZORPAYX_${this.config.get<string>("RAZORPAYX_MODE") ?? "TEST"}`
        : configuredProvider;
    const candidates = await this.prisma.$queryRaw<
      Array<{
        entry_id: string;
        booking_id: string;
        venue_id: string;
        partner_id: string;
        currency: string;
        capture_at: Date;
        cutoff_minutes: number;
        amount_paise: bigint;
        bank_account_id: string;
        bank_account_version: number;
        payout_limit_paise: bigint | null;
        financial_snapshot: unknown;
      }>
    >`
      SELECT j.id entry_id, j.booking_id, j.venue_id, j.partner_id, j.currency,
        j.capture_at, venue.financial_cutoff_minutes cutoff_minutes,
        -p.amount_paise amount_paise, bank.id bank_account_id,
        bank.version bank_account_version, partner.payout_limit_paise
        , b.financial_snapshot
      FROM financial_journal_entries j
      JOIN financial_postings p ON p.journal_entry_id = j.id AND p.account = 'PARTNER_ENTITLEMENT'
      JOIN bookings b ON b.id = j.booking_id
      JOIN payments pay ON pay.id = j.payment_id AND pay.gateway_settled_at IS NOT NULL
      JOIN venues venue ON venue.id = j.venue_id
      JOIN partners partner ON partner.id = j.partner_id AND partner.status = 'ACTIVE'
      JOIN LATERAL (
        SELECT id, version FROM partner_bank_accounts
        WHERE partner_id = j.partner_id AND status = 'APPROVED'
          AND is_primary = true AND beneficiary_approved_at IS NOT NULL
        ORDER BY is_primary DESC, reviewed_at DESC NULLS LAST LIMIT 1
      ) bank ON true
      LEFT JOIN settlement_allocations a ON a.journal_entry_id = j.id AND a.recovered_at IS NULL
      WHERE j.payout_eligible = true AND j.capture_at IS NOT NULL
        AND a.journal_entry_id IS NULL
        AND partner_bank_payout_eligible(j.partner_id, bank.id, bank.version)
        AND NOT EXISTS (SELECT 1 FROM refunds r WHERE r.booking_id = j.booking_id
          AND r.status IN ('PENDING', 'PROCESSING', 'PROCESSED', 'EXCEPTION_REVIEW'))
        AND NOT EXISTS (SELECT 1 FROM financial_exceptions exception
          WHERE exception.entity_type = 'booking' AND exception.entity_id = j.booking_id::text
            AND exception.category = 'FULL_DISCOUNT_CANCELLATION'
            AND exception.status = 'OPEN')
      ORDER BY j.capture_at
    `;
    const gstCompatible = [];
    for (const row of candidates) {
      const safety = this.assessSettlementGst(row.financial_snapshot, row.capture_at);
      if (!safety.eligible) {
        await this.recordSettlementGstHold(row.booking_id, safety);
        continue;
      }
      gstCompatible.push(row);
    }
    const now = new Date();
    const ready = gstCompatible
      .map((row) => ({
        ...row,
        eligibility: settlementEligibilityAt(
          row.capture_at,
          row.cutoff_minutes,
          workingDays,
          holidays,
        ),
      }))
      .filter((row) => row.eligibility <= now);
    const finalizedGroups = new Set(
      (
        await this.prisma.$queryRaw<
          Array<{
            partner_id: string;
            bank_account_id: string;
            bank_account_version: number;
            currency: string;
            cycle_date: Date;
            provider: string;
          }>
        >`
          SELECT partner_id, bank_account_id, bank_account_version, currency,
            cycle_date, provider
          FROM settlement_batches
          WHERE finalized_at IS NOT NULL`
      ).map(
        (row) =>
          `${row.partner_id}|${row.bank_account_id}|${row.bank_account_version}|${row.currency}|${row.cycle_date.toISOString().slice(0, 10)}|${row.provider}`,
      ),
    );
    const deferLateArrivals = this.booleanConfig(
      "SETTLEMENT_LATE_ARRIVAL_NEXT_CYCLE",
      false,
    );
    const adjustedReady = ready.map((row) => {
      const originalCycle = row.eligibility.toISOString().slice(0, 10);
      const originalKey = `${row.partner_id}|${row.bank_account_id}|${row.bank_account_version}|${row.currency}|${originalCycle}|${provider}`;
      if (!deferLateArrivals || !finalizedGroups.has(originalKey))
        return { ...row, settlementCycle: originalCycle };
      const nextCycle = addWorkingDays(originalCycle, 1, holidays);
      return {
        ...row,
        settlementCycle: nextCycle,
        eligibility: closeDeadlineUtc(nextCycle, row.cutoff_minutes),
      };
    });
    const groups = new Map<string, typeof adjustedReady>();
    for (const row of adjustedReady) {
      const cycle = row.settlementCycle;
      const key = `${row.partner_id}|${row.bank_account_id}|${row.bank_account_version}|${row.currency}|${cycle}|${provider}`;
      groups.set(key, [...(groups.get(key) ?? []), row]);
    }
    for (const [key, allocations] of groups)
      await this.prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`settlement:${key}`}))`;
        const stillAvailable = await tx.$queryRaw<
          Array<{ id: string }>
        >(Prisma.sql`
        SELECT j.id FROM financial_journal_entries j
        WHERE j.id IN (${Prisma.join(
          allocations.map((item) => Prisma.sql`${item.entry_id}::uuid`),
        )})
          AND NOT EXISTS (SELECT 1 FROM settlement_allocations a
            WHERE a.journal_entry_id = j.id AND a.recovered_at IS NULL)
        FOR UPDATE`);
        const availableIds = new Set(stillAvailable.map((item) => item.id));
        const pending = allocations.filter((item) =>
          availableIds.has(item.entry_id),
        );
        if (pending.length === 0) return;
        const [
          partnerId,
          bankId,
          bankVersion,
          currency,
          cycle,
          selectedProvider,
        ] = key.split("|");
        const limit = pending[0].payout_limit_paise;
        const closingEvidence = allocations
          .filter((item) => availableIds.has(item.entry_id))
          .map((item) => ({
            venueId: item.venue_id,
            cutoffMinutes: item.cutoff_minutes,
            cycleDate: cycle,
          }))
          .sort((a, b) => a.venueId.localeCompare(b.venueId));
        const finalizationCutoffAt = allocations
          .filter((item) => availableIds.has(item.entry_id))
          .map((item) => closeDeadlineUtc(cycle, item.cutoff_minutes))
          .reduce(
            (latest, current) => (current > latest ? current : latest),
            new Date(0),
          );
        const open = await tx.$queryRaw<Array<{ id: string }>>`
          SELECT id FROM settlement_batches
          WHERE partner_id = ${partnerId}::uuid AND bank_account_id = ${bankId}::uuid
            AND bank_account_version = ${Number(bankVersion)} AND currency = ${currency}
            AND cycle_date = ${cycle}::date AND provider = ${selectedProvider}
            AND finalized_at IS NULL
            AND (status = 'READY' OR (status = 'HELD' AND hold_reason IN
              ('SETTLEMENT_PROVIDER_DISABLED', 'PARTNER_PAYOUT_LIMIT',
               'BENEFICIARY_UNAVAILABLE', 'INSUFFICIENT_RAZORPAYX_FUNDING')))
          ORDER BY created_at FOR UPDATE LIMIT 1`;
        let batchId = open[0]?.id;
        if (!batchId) {
          const versions = await tx.$queryRaw<Array<{ version: number }>>`
            SELECT count(*)::int + 1 version FROM settlement_batches
            WHERE partner_id = ${partnerId}::uuid AND bank_account_id = ${bankId}::uuid
              AND bank_account_version = ${Number(bankVersion)} AND currency = ${currency}
              AND cycle_date = ${cycle}::date AND provider = ${selectedProvider}`;
          batchId = randomUUID();
          const grossEntitlement = pending.reduce(
            (sum, row) => sum + row.amount_paise,
            0n,
          );
          const tds = calculateTdsPaise(grossEntitlement);
          const netPayout = grossEntitlement - tds;
          const heldReason =
            selectedProvider === "DISABLED"
              ? "SETTLEMENT_PROVIDER_DISABLED"
              : limit !== null && netPayout > limit
                ? "PARTNER_PAYOUT_LIMIT"
                : null;
          await tx.$executeRaw`
            INSERT INTO settlement_batches
              (id, idempotency_key, partner_id, bank_account_id, bank_account_version,
               currency, cycle_date, provider, status, amount_paise,
               gross_entitlement_paise, tds_rate_bps, tds_paise, net_payout_paise,
               eligibility_at, hold_reason, finalization_cutoff_at, closing_evidence)
            VALUES (${batchId}::uuid, ${`settlement:${key}:v${versions[0]?.version ?? 1}`},
              ${partnerId}::uuid, ${bankId}::uuid, ${Number(bankVersion)}, ${currency},
              ${cycle}::date, ${selectedProvider}, ${heldReason ? "HELD" : "READY"},
              ${netPayout}, ${grossEntitlement}, ${TDS_RATE_BPS}, ${tds}, ${netPayout},
              ${pending[0].eligibility}, ${heldReason},
              ${finalizationCutoffAt}, ${JSON.stringify(closingEvidence)}::jsonb)`;
        }
        for (const allocation of pending) {
          const allocated = await tx.$queryRaw<Array<{ id: string }>>`
          INSERT INTO settlement_allocations
            (id, batch_id, journal_entry_id, booking_id, venue_id, amount_paise)
          VALUES (${randomUUID()}::uuid, ${batchId}::uuid, ${allocation.entry_id}::uuid,
            ${allocation.booking_id}::uuid, ${allocation.venue_id}::uuid, ${allocation.amount_paise})
          ON CONFLICT (journal_entry_id) WHERE recovered_at IS NULL DO NOTHING RETURNING id`;
          if (!allocated[0]) continue;
          const ledgerId = randomUUID();
          const source = `settlement-allocation:${allocation.entry_id}`;
          await tx.$executeRaw`
          INSERT INTO financial_journal_entries
            (id, source_event_key, event_type, booking_id, payment_id, venue_id,
             partner_id, currency, occurred_at, capture_at, discount_funding,
             tax_treatment, payout_eligible, policy_snapshot)
          SELECT ${ledgerId}::uuid, ${source}, 'SETTLEMENT_ALLOCATED', booking_id,
            payment_id, venue_id, partner_id, currency, now(), capture_at,
            discount_funding, tax_treatment, false, policy_snapshot
          FROM financial_journal_entries WHERE id = ${allocation.entry_id}::uuid`;
          await this.insertPostings(tx, ledgerId, currency, [
            { account: "PARTNER_ENTITLEMENT", amount: allocation.amount_paise },
            {
              account: "SETTLEMENT_ALLOCATION",
              amount: -allocation.amount_paise,
            },
          ]);
        }
        const totals = await tx.$queryRaw<Array<{ gross: bigint }>>`
          SELECT COALESCE(sum(amount_paise), 0)::bigint gross
          FROM settlement_allocations WHERE batch_id = ${batchId}::uuid`;
        const grossEntitlement = totals[0]?.gross ?? 0n;
        const tds = calculateTdsPaise(grossEntitlement);
        const netPayout = calculateNetPayoutPaise(grossEntitlement);
        await tx.$executeRaw`
          UPDATE settlement_batches batch SET
            amount_paise = ${netPayout},
            gross_entitlement_paise = ${grossEntitlement},
            tds_rate_bps = ${TDS_RATE_BPS},
            tds_paise = ${tds},
            net_payout_paise = ${netPayout},
            eligibility_at = LEAST(batch.eligibility_at, ${pending[0].eligibility}),
            finalization_cutoff_at = GREATEST(
              COALESCE(batch.finalization_cutoff_at, ${finalizationCutoffAt}),
              ${finalizationCutoffAt}),
            closing_evidence = ${JSON.stringify(closingEvidence)}::jsonb,
            status = CASE
              WHEN batch.provider = 'DISABLED' THEN 'HELD'
              WHEN ${limit}::bigint IS NOT NULL AND ${netPayout} > ${limit}::bigint THEN 'HELD'
              ELSE 'READY'
            END,
            hold_reason = CASE
              WHEN batch.provider = 'DISABLED' THEN 'SETTLEMENT_PROVIDER_DISABLED'
              WHEN ${limit}::bigint IS NOT NULL AND ${netPayout} > ${limit}::bigint
                THEN 'PARTNER_PAYOUT_LIMIT'
              ELSE NULL
            END,
            updated_at = now()
          WHERE batch.id = ${batchId}::uuid AND ${grossEntitlement} > 0`;
      });
    await this.finalizeDueSettlementBatches();
  }

  /**
   * Finalization is a durable barrier between allocation and provider
   * submission. Membership and amount are never changed after this update;
   * late eligible entries receive a new settlement cycle/version.
   */
  private async finalizeDueSettlementBatches(): Promise<void> {
    const holidayRows = await this.prisma.$queryRaw<
      Array<{ holiday_date: Date }>
    >`SELECT holiday_date FROM banking_holidays`;
    const holidays = new Set(
      holidayRows.map((row) => row.holiday_date.toISOString().slice(0, 10)),
    );
    const workingDays = this.integerConfig("SETTLEMENT_WORKING_DAYS", 2, 0, 10);
    await this.prisma.$transaction(async (tx) => {
      const due = await tx.$queryRaw<
        Array<{
          id: string;
          partner_id: string;
          currency: string;
          cycle_date: Date;
        }>
      >`
        SELECT id, partner_id, currency, cycle_date
        FROM settlement_batches
        WHERE finalized_at IS NULL
          AND finalization_cutoff_at IS NOT NULL
          AND status IN ('READY', 'HELD')
        ORDER BY finalization_cutoff_at, id
        FOR UPDATE SKIP LOCKED`;
      for (const batch of due) {
        // Include all payout-eligible evidence for the partner/cycle, not
        // merely rows already allocated to this batch. A captured transaction
        // awaiting gateway settlement can therefore keep the last venue's
        // closing barrier open without being silently omitted.
        const relevant = await tx.$queryRaw<
          Array<{
            booking_id: string;
            venue_id: string;
            cutoff_minutes: number | null;
            capture_at: Date;
            financial_snapshot: unknown;
          }>
        >`
          SELECT DISTINCT j.booking_id, j.venue_id,
            venue.financial_cutoff_minutes cutoff_minutes,
            j.capture_at, booking.financial_snapshot
          FROM financial_journal_entries j
          JOIN financial_postings posting
            ON posting.journal_entry_id = j.id
           AND posting.account = 'PARTNER_ENTITLEMENT'
          JOIN venues venue ON venue.id = j.venue_id
          JOIN bookings booking ON booking.id = j.booking_id
          WHERE j.partner_id = ${batch.partner_id}::uuid
            AND j.currency = ${batch.currency}
            AND j.payout_eligible = true
            AND j.capture_at IS NOT NULL
            AND j.payment_id IS NOT NULL
            AND EXISTS (
              SELECT 1 FROM payments payment
              WHERE payment.id = j.payment_id
            )`;
        const cycle = batch.cycle_date.toISOString().slice(0, 10);
        const evidence = new Map<
          string,
          { venueId: string; cutoffMinutes: number; cycleDate: string }
        >();
        let missingSchedule = false;
        let gstUnsafe = false;
        let latest = new Date(0);
        for (const row of relevant) {
          const safety = this.assessSettlementGst(row.financial_snapshot, row.capture_at);
          if (!safety.eligible) {
            await this.recordSettlementGstHoldInTransaction(tx, row.booking_id, safety);
            await tx.$executeRaw`
              UPDATE settlement_batches
              SET status = 'HELD', hold_reason = ${GST_SETTLEMENT_REVIEW_REASON},
                  updated_at = now()
              WHERE id = ${batch.id}::uuid AND finalized_at IS NULL`;
            gstUnsafe = true;
            missingSchedule = true;
            continue;
          }
          if (row.cutoff_minutes === null) {
            missingSchedule = true;
            continue;
          }
          const eligibility = settlementEligibilityAt(
            row.capture_at,
            row.cutoff_minutes,
            workingDays,
            holidays,
          );
          if (eligibility.toISOString().slice(0, 10) !== cycle) continue;
          const close = closeDeadlineUtc(cycle, row.cutoff_minutes);
          if (close > latest) latest = close;
          evidence.set(row.venue_id, {
            venueId: row.venue_id,
            cutoffMinutes: row.cutoff_minutes,
            cycleDate: cycle,
          });
        }
        if (gstUnsafe) continue;
        if (missingSchedule) {
          await tx.$executeRaw`
            UPDATE settlement_batches
            SET status = 'HELD', hold_reason = 'MISSING_VENUE_CLOSING_EVIDENCE',
                updated_at = now()
            WHERE id = ${batch.id}::uuid AND finalized_at IS NULL`;
          continue;
        }
        const closingEvidence = [...evidence.values()].sort((a, b) =>
          a.venueId.localeCompare(b.venueId),
        );
        if (latest.getTime() === 0) continue;
        await tx.$executeRaw`
          UPDATE settlement_batches
          SET finalization_cutoff_at = ${latest},
              closing_evidence = ${JSON.stringify(closingEvidence)}::jsonb,
              finalized_at = CASE
                WHEN ${latest} <= now() THEN COALESCE(finalized_at, now())
                ELSE finalized_at
              END,
              updated_at = now()
          WHERE id = ${batch.id}::uuid AND finalized_at IS NULL`;
      }
    });
  }

  private async executePayouts(): Promise<void> {
    if (!this.booleanConfig("PAYOUT_AUTOMATION_ENABLED", false)) return;
    if (this.booleanConfig("PAYOUT_KILL_SWITCH", true)) return;
    const provider =
      this.config.get<string>("SETTLEMENT_PROVIDER") ?? "DISABLED";
    if (provider === "RAZORPAYX") return this.razorpayX?.executePayouts();
    if (
      provider !== "FAKE" ||
      !this.booleanConfig("PAYOUT_FAKE_PROVIDER_ENABLED", false)
    )
      return;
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
    await this.submitCreatedFakeAttempts();
    for (let count = 0; count < 20; count += 1) {
      const prepared = await this.prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('activ:daily-payout-limit'))`;
        const candidates = await tx.$queryRaw<
          Array<{
            id: string;
          }>
        >`
            SELECT b.id
            FROM settlement_batches b
            WHERE b.status = 'READY' AND b.provider = 'FAKE' AND b.eligibility_at <= now()
            ORDER BY b.eligibility_at LIMIT 1`;
        const candidate = candidates[0];
        if (!candidate) return null;

        const candidateBookings = await tx.$queryRaw<
          Array<{ booking_id: string }>
        >`
          SELECT booking_id FROM settlement_allocations
          WHERE batch_id = ${candidate.id}::uuid ORDER BY booking_id
        `;
        for (const row of candidateBookings)
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`booking-finance:${row.booking_id}`}))`;

        const gstEvidence = await tx.$queryRaw<
          Array<{ booking_id: string; capture_at: Date | null; financial_snapshot: unknown }>
        >`
          SELECT allocation.booking_id, journal.capture_at, booking.financial_snapshot
          FROM settlement_allocations allocation
          JOIN financial_journal_entries journal ON journal.id = allocation.journal_entry_id
          JOIN bookings booking ON booking.id = allocation.booking_id
          WHERE allocation.batch_id = ${candidate.id}::uuid
          ORDER BY allocation.booking_id
        `;
        for (const row of gstEvidence) {
          const safety = this.assessSettlementGst(row.financial_snapshot, row.capture_at);
          if (!safety.eligible) {
            await this.recordSettlementGstHoldInTransaction(tx, row.booking_id, safety);
            await tx.$executeRaw`
              UPDATE settlement_batches SET status = 'HELD',
                hold_reason = ${GST_SETTLEMENT_REVIEW_REASON}, updated_at = now()
              WHERE id = ${candidate.id}::uuid AND status = 'READY'
            `;
            return { held: true } as const;
          }
        }

        const rows = await tx.$queryRaw<
          Array<{
            id: string;
            amount_paise: bigint;
            gross_entitlement_paise: bigint | null;
            tds_paise: bigint | null;
            net_payout_paise: bigint | null;
            payout_limit_paise: bigint | null;
          }>
        >`
          SELECT b.id, b.amount_paise, partner.payout_limit_paise
          FROM settlement_batches b
          JOIN partner_bank_accounts bank ON bank.id = b.bank_account_id
            AND bank.version = b.bank_account_version AND bank.status = 'APPROVED'
            AND bank.beneficiary_approved_at IS NOT NULL
          JOIN partners partner ON partner.id = b.partner_id AND partner.status = 'ACTIVE'
          WHERE b.id = ${candidate.id}::uuid AND b.status = 'READY'
          FOR UPDATE SKIP LOCKED`;
        const batch = rows[0];
        if (!batch) return null;

        await tx.$queryRaw`
          SELECT booking.id FROM bookings booking
          JOIN settlement_allocations allocation ON allocation.booking_id = booking.id
          WHERE allocation.batch_id = ${batch.id}::uuid FOR UPDATE OF booking`;
        const refunds = await tx.$queryRaw<Array<{ exists: boolean }>>`
          SELECT EXISTS(
            SELECT 1 FROM refunds refund
            JOIN settlement_allocations allocation ON allocation.booking_id = refund.booking_id
            WHERE allocation.batch_id = ${batch.id}::uuid
              AND refund.status IN ('PENDING', 'PROCESSING', 'PROCESSED', 'EXCEPTION_REVIEW')
          ) exists`;
        if (refunds[0]?.exists) {
          await tx.$executeRaw`UPDATE settlement_batches SET status = 'HELD',
            hold_reason = 'REFUND_AFTER_ALLOCATION', updated_at = now()
            WHERE id = ${batch.id}::uuid AND status = 'READY'`;
          return { held: true } as const;
        }

        const paid = await tx.$queryRaw<Array<{ total: bigint }>>`
          SELECT COALESCE(sum(amount_paise), 0)::bigint total FROM settlement_batches
          WHERE status IN ('PROCESSING', 'UNKNOWN', 'COMPLETED')
            AND updated_at >= date_trunc('day', now() AT TIME ZONE 'Asia/Kolkata') AT TIME ZONE 'Asia/Kolkata'`;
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
            hold_reason = ${reason}, updated_at = now()
            WHERE id = ${batch.id}::uuid AND status = 'READY'`;
          return { held: true } as const;
        }

        const numbers = await tx.$queryRaw<Array<{ next: number }>>`
          SELECT COALESCE(max(attempt_number), 0)::int + 1 next FROM payout_attempts
          WHERE batch_id = ${batch.id}::uuid`;
        const attemptNumber = numbers[0]?.next ?? 1;
        const attemptId = randomUUID();
        await tx.$executeRaw`INSERT INTO payout_attempts
          (id, batch_id, attempt_number, idempotency_key, provider, status)
          VALUES (${attemptId}::uuid, ${batch.id}::uuid, ${attemptNumber},
            ${`payout:${batch.id}:${attemptNumber}`}, 'FAKE', 'CREATED')`;
        const moved = await tx.$executeRaw`UPDATE settlement_batches
          SET status = 'PROCESSING', hold_reason = NULL, updated_at = now()
          WHERE id = ${batch.id}::uuid AND status = 'READY'`;
        if (moved !== 1) throw new Error("Payout batch ownership was lost");
        return {
          held: false,
          attemptId,
          batchId: batch.id,
          attemptNumber,
        } as const;
      });
      if (!prepared) break;
      if (prepared.held) continue;
      await this.submitCreatedFakeAttempt(
        prepared.attemptId,
        prepared.batchId,
        prepared.attemptNumber,
      );
    }
  }

  private async submitCreatedFakeAttempts(): Promise<void> {
    const attempts = await this.prisma.$queryRaw<
      Array<{ id: string; batch_id: string; attempt_number: number }>
    >`
      SELECT attempt.id, attempt.batch_id, attempt.attempt_number
      FROM payout_attempts attempt
      JOIN settlement_batches batch ON batch.id = attempt.batch_id
      WHERE attempt.provider = 'FAKE' AND attempt.status = 'CREATED'
        AND batch.status = 'PROCESSING'
      ORDER BY attempt.created_at LIMIT 20`;
    for (const attempt of attempts)
      await this.submitCreatedFakeAttempt(
        attempt.id,
        attempt.batch_id,
        attempt.attempt_number,
      );
  }

  private async submitCreatedFakeAttempt(
    attemptId: string,
    batchId: string,
    attemptNumber: number,
  ): Promise<void> {
    // A real adapter must reconcile this stable key before retrying an
    // uncertain call. No database transaction spans the provider boundary.
    await this.prisma.$transaction(async (tx) => {
      const moved =
        await tx.$executeRaw`UPDATE payout_attempts SET status = 'UNKNOWN',
        provider_reference = ${`fake:${batchId}:${attemptNumber}`}, updated_at = now()
        WHERE id = ${attemptId}::uuid AND status = 'CREATED'`;
      if (moved === 0) return;
      await tx.$executeRaw`UPDATE settlement_batches SET status = 'UNKNOWN',
        updated_at = now() WHERE id = ${batchId}::uuid AND status = 'PROCESSING'`;
    });
  }

  private async reconcilePayouts(): Promise<void> {
    if (
      (this.config.get<string>("SETTLEMENT_PROVIDER") ?? "DISABLED") ===
      "RAZORPAYX"
    )
      return this.razorpayX?.reconcilePayouts();
    if (
      (this.config.get<string>("SETTLEMENT_PROVIDER") ?? "DISABLED") !== "FAKE"
    )
      return;
    const attempts = await this.prisma.$queryRaw<
      Array<{
        id: string;
        batch_id: string;
        amount_paise: bigint;
        currency: string;
        partner_id: string;
        gross_entitlement_paise: bigint | null;
        tds_paise: bigint | null;
        net_payout_paise: bigint | null;
        provider_reference: string;
      }>
    >`
      SELECT a.id, a.batch_id, b.amount_paise, b.currency, b.partner_id,
        b.gross_entitlement_paise, b.tds_paise, b.net_payout_paise, a.provider_reference
      FROM payout_attempts a JOIN settlement_batches b ON b.id = a.batch_id
      WHERE a.status = 'UNKNOWN' AND a.provider = 'FAKE' AND a.provider_reference IS NOT NULL
      ORDER BY a.created_at LIMIT 50`;
    const fakeResult =
      this.config.get<string>("FAKE_PAYOUT_RESULT") ?? "CONFIRMED";
    if (fakeResult === "TIMEOUT") return;
    for (const attempt of attempts) {
      if (fakeResult === "FAILED") {
        await this.prisma.$transaction(async (tx) => {
          await tx.$executeRaw`UPDATE payout_attempts SET status = 'FAILED',
            error = 'Fake provider rejected payout', updated_at = now()
            WHERE id = ${attempt.id}::uuid AND status = 'UNKNOWN'`;
          await tx.$executeRaw`UPDATE settlement_batches SET status = 'FAILED',
            hold_reason = 'PROVIDER_REJECTED', updated_at = now()
            WHERE id = ${attempt.batch_id}::uuid AND status = 'UNKNOWN'`;
        });
        continue;
      }
      await this.prisma.$transaction(async (tx) => {
        const payoutEvent =
          fakeResult === "REVERSED" ? "PAYOUT_REVERSED" : "PAYOUT_COMPLETED";
        const source = `${payoutEvent.toLowerCase()}:${attempt.id}`;
        const existing = await tx.$queryRaw<Array<{ exists: boolean }>>`
        SELECT EXISTS(SELECT 1 FROM financial_journal_entries WHERE source_event_key = ${source}) exists`;
        if (!existing[0]?.exists) {
          const allocation = await tx.$queryRaw<
            Array<{ booking_id: string; venue_id: string }>
          >`
          SELECT booking_id, venue_id FROM settlement_allocations
          WHERE batch_id = ${attempt.batch_id}::uuid ORDER BY created_at LIMIT 1`;
          if (!allocation[0]) throw new Error("Payout batch has no allocation");
          const entryId = randomUUID();
          await tx.$executeRaw`INSERT INTO financial_journal_entries
          (id, source_event_key, event_type, booking_id, venue_id, partner_id, currency,
           occurred_at, discount_funding, tax_treatment, payout_eligible)
          VALUES (${entryId}::uuid, ${source}, ${payoutEvent},
            ${allocation[0].booking_id}::uuid, ${allocation[0].venue_id}::uuid,
            ${attempt.partner_id}::uuid, ${attempt.currency}, now(), 'NONE', 'NOT_APPLICABLE', false)`;
          const gross = attempt.gross_entitlement_paise ?? attempt.amount_paise;
          const net = attempt.net_payout_paise ?? attempt.amount_paise;
          const tds = attempt.tds_paise ?? 0n;
          await this.insertPostings(tx, entryId, attempt.currency, fakeResult === "REVERSED"
            ? [
                { account: "SETTLEMENT_ALLOCATION", amount: gross },
                { account: "REVERSAL", amount: -gross },
              ]
            : [
                { account: "SETTLEMENT_ALLOCATION", amount: gross },
                { account: "TDS_WITHHOLDING_LIABILITY", amount: -tds },
                { account: "COMPLETED_PAYOUT", amount: -net },
              ]);
        }
        await tx.$executeRaw`UPDATE payout_attempts SET status = ${fakeResult === "REVERSED" ? "REVERSED" : "CONFIRMED"},
        bank_utr = ${fakeResult === "REVERSED" ? null : `FAKEUTR${attempt.id.replace(/-/g, "").slice(0, 16)}`}, updated_at = now()
        WHERE id = ${attempt.id}::uuid AND status = 'UNKNOWN'`;
        await tx.$executeRaw`UPDATE settlement_batches SET status = ${fakeResult === "REVERSED" ? "REVERSED" : "COMPLETED"},
        updated_at = now() WHERE id = ${attempt.batch_id}::uuid AND status = 'UNKNOWN'`;
      });
    }
  }

  private async monitorRefunds(): Promise<void> {
    await this.prisma.$executeRaw`
      INSERT INTO financial_exceptions
        (id, exception_key, category, severity, entity_type, entity_id, details)
      SELECT gen_random_uuid(), 'stale-refund:' || id, 'STALE_REFUND', 'WARNING',
        'refund', id::text, jsonb_build_object('status', status, 'updatedAt', updated_at)
      FROM refunds WHERE status = 'PROCESSING' AND updated_at < now() - interval '15 minutes'
      ON CONFLICT (exception_key) DO NOTHING`;
    await this.prisma.$executeRaw`
      INSERT INTO financial_exceptions
        (id, exception_key, category, severity, entity_type, entity_id, details)
      SELECT gen_random_uuid(), 'refund-entitlement:' || refund.id,
        'REFUND_ENTITLEMENT_RECONCILIATION_REQUIRED', 'WARNING',
        'refund', refund.id::text,
        jsonb_build_object('bookingId', refund.booking_id,
          'paymentId', refund.payment_id, 'amountPaise', refund.amount_paise::text,
          'refundStatus', refund.status, 'policy', ${this.refundPolicy()})
      FROM refunds refund
      WHERE refund.status = 'PROCESSED'
      ON CONFLICT (exception_key) DO UPDATE SET
        category = EXCLUDED.category, severity = EXCLUDED.severity,
        details = EXCLUDED.details`;
    await this.prisma.$executeRaw`
      UPDATE settlement_batches batch SET status = 'HELD',
        hold_reason = 'REFUND_AFTER_ALLOCATION', updated_at = now()
      WHERE batch.status = 'READY' AND EXISTS (
        SELECT 1 FROM settlement_allocations allocation
        JOIN refunds refund ON refund.booking_id = allocation.booking_id
        WHERE allocation.batch_id = batch.id
          AND refund.status IN ('PENDING','PROCESSING','PROCESSED','EXCEPTION_REVIEW'))`;
    await this.prisma.$executeRaw`
      INSERT INTO financial_exceptions
        (id, exception_key, category, severity, entity_type, entity_id, details)
      SELECT gen_random_uuid(), 'refund-payout-phase:' || refund.id,
        CASE WHEN batch.status = 'COMPLETED' THEN 'REFUND_AFTER_PAYOUT'
          WHEN batch.status IN ('PROCESSING','UNKNOWN') THEN 'REFUND_DURING_PAYOUT'
          ELSE 'REFUND_REQUIRES_ALLOCATION' END,
        CASE WHEN batch.status IN ('PROCESSING','UNKNOWN','COMPLETED') THEN 'CRITICAL' ELSE 'WARNING' END,
        'refund', refund.id::text,
        jsonb_build_object('bookingId', refund.booking_id, 'amountPaise', refund.amount_paise::text,
          'batchId', batch.id, 'batchStatus', batch.status, 'policy', ${this.refundPolicy()})
      FROM refunds refund JOIN settlement_allocations allocation ON allocation.booking_id = refund.booking_id
      JOIN settlement_batches batch ON batch.id = allocation.batch_id
      WHERE refund.status IN ('PENDING','PROCESSING','PROCESSED','EXCEPTION_REVIEW')
      ON CONFLICT (exception_key) DO UPDATE SET
        status = CASE
          WHEN financial_exceptions.category IS DISTINCT FROM EXCLUDED.category
            OR financial_exceptions.severity IS DISTINCT FROM EXCLUDED.severity
          THEN 'OPEN' ELSE financial_exceptions.status END,
        resolved_at = CASE
          WHEN financial_exceptions.category IS DISTINCT FROM EXCLUDED.category
            OR financial_exceptions.severity IS DISTINCT FROM EXCLUDED.severity
          THEN NULL ELSE financial_exceptions.resolved_at END,
        category = EXCLUDED.category, severity = EXCLUDED.severity,
        details = EXCLUDED.details`;
  }

  private async monitorEligibility(): Promise<void> {
    await this.prisma.$executeRaw`
      INSERT INTO financial_exceptions
        (id, exception_key, category, severity, entity_type, entity_id, details)
      SELECT gen_random_uuid(), 'unclassified-entry:' || id, 'UNCLASSIFIED_FINANCIAL_ENTRY',
        'WARNING', 'journal_entry', id::text,
        jsonb_build_object('reason', exception_reason, 'bookingId', booking_id)
      FROM financial_journal_entries WHERE payout_eligible = false
        AND event_type = 'PAYMENT_CAPTURED' AND exception_reason IS NOT NULL
      ON CONFLICT (exception_key) DO NOTHING`;
  }

  private async monitorExceptions(): Promise<void> {
    await this.prisma.$executeRaw`
      INSERT INTO financial_exceptions
        (id, exception_key, category, severity, entity_type, entity_id, details)
      SELECT gen_random_uuid(), 'exhausted-event:' || id, 'FINANCIAL_EVENT_RETRIES_EXHAUSTED',
        'CRITICAL', 'financial_event', id::text,
        jsonb_build_object('eventType', event_type, 'lastError', last_error, 'attempts', attempt_count)
      FROM financial_events WHERE status = 'FAILED' AND attempt_count >= 10
      ON CONFLICT (exception_key) DO UPDATE SET details = EXCLUDED.details
        WHERE financial_exceptions.status <> 'RESOLVED'`;
    await this.prisma.$executeRaw`
      INSERT INTO financial_exceptions
        (id, exception_key, category, severity, entity_type, entity_id, details)
      SELECT gen_random_uuid(), 'stale-job:' || job_key, 'STALE_FINANCIAL_JOB', 'CRITICAL',
        'worker_job', job_key, jsonb_build_object('leaseExpiresAt', lease_expires_at)
      FROM financial_worker_jobs WHERE status = 'PROCESSING' AND lease_expires_at < now()
      ON CONFLICT (exception_key) DO UPDATE SET details = EXCLUDED.details, status = 'OPEN', resolved_at = NULL`;
  }

  private async heartbeat(starting: boolean): Promise<void> {
    try {
      await this.prisma.$executeRaw`
        INSERT INTO financial_worker_heartbeats
          (worker_id, started_at, heartbeat_at, version, metadata)
        VALUES (${this.workerId}, now(), now(), ${process.env.npm_package_version ?? "unknown"},
          ${JSON.stringify({ pid: process.pid, hostname: hostname() })}::jsonb)
        ON CONFLICT (worker_id) DO UPDATE SET heartbeat_at = now(),
          metadata = EXCLUDED.metadata`;
      if (starting)
        this.logger.log(`Financial worker ${this.workerId} started`);
    } catch (error) {
      this.logger.error("Financial worker heartbeat failed", error);
    }
  }

  private scheduleHeartbeat(starting: boolean): Promise<void> {
    if (this.stopping) return Promise.resolve();
    if (this.heartbeatInFlight) return this.heartbeatInFlight;
    const heartbeat = this.heartbeat(starting).finally(() => {
      if (this.heartbeatInFlight === heartbeat)
        this.heartbeatInFlight = undefined;
    });
    this.heartbeatInFlight = heartbeat;
    return heartbeat;
  }

  private readSnapshot(value: unknown) {
    const snapshot = value as {
      schemaVersion?: number;
      total?: number;
      tax?: number;
      gst?: {
        enabled?: boolean;
        rateBps?: number;
        partnerCommission?: { totalPaise?: number };
        customerPlatformFee?: { totalPaise?: number };
      };
      financial?: {
        netSlotAmountPaise?: number;
        partnerNetBasePaise?: number;
        platformFundedDiscountPaise?: number;
        discountFunding?: string;
        customerPlatformFee?: { amountPaise?: number };
        partnerCommission?: { amountPaise?: number };
        partnerEntitlementPaise?: number;
      };
    };
    const amounts = [
      snapshot.total,
      snapshot.tax,
      snapshot.financial?.netSlotAmountPaise,
      snapshot.financial?.customerPlatformFee?.amountPaise,
      snapshot.financial?.partnerCommission?.amountPaise,
    ];
    if (
      (snapshot.schemaVersion !== 2 && snapshot.schemaVersion !== 3) ||
      amounts.some(
        (amount) => !Number.isSafeInteger(amount) || Number(amount) < 0,
      ) ||
      !snapshot.financial?.discountFunding
    )
      throw new Error("Invalid immutable booking financial snapshot");
    return snapshot as Required<typeof snapshot> & {
      financial: {
        netSlotAmountPaise: number;
        partnerNetBasePaise?: number;
        platformFundedDiscountPaise?: number;
        discountFunding: string;
        customerPlatformFee: { amountPaise: number };
        partnerCommission: { amountPaise: number };
        partnerEntitlementPaise?: number;
      };
    };
  }

  private assessSettlementGst(snapshot: unknown, capturedAt?: Date | null) {
    return assessSettlementGstSnapshot(snapshot, {
      capturedAt,
      historicalCompatibilityCutoffAt: settlementGstCompatibilityCutoff(
        this.config.get<string>("GST_HISTORICAL_COMPATIBILITY_CUTOFF_AT"),
      ),
    });
  }

  private async recordSettlementGstHold(
    bookingId: string,
    result: ReturnType<typeof assessSettlementGstSnapshot>,
  ): Promise<void> {
    await this.prisma.$executeRaw`
      INSERT INTO financial_exceptions
        (id, exception_key, category, severity, entity_type, entity_id, details)
      VALUES (
        ${randomUUID()}::uuid,
        ${`gst-settlement:${bookingId}`},
        ${GST_SETTLEMENT_REVIEW_CATEGORY}, 'CRITICAL', 'booking', ${bookingId},
        ${JSON.stringify({
          reason: result.reason ?? GST_SETTLEMENT_REVIEW_REASON,
          code: result.code,
          bookingId,
        })}::jsonb
      )
      ON CONFLICT (exception_key) DO UPDATE SET
        status = 'OPEN', resolved_at = NULL, details = EXCLUDED.details
    `;
  }

  private async recordSettlementGstHoldInTransaction(
    tx: Prisma.TransactionClient,
    bookingId: string,
    result: ReturnType<typeof assessSettlementGstSnapshot>,
  ): Promise<void> {
    await tx.$executeRaw`
      INSERT INTO financial_exceptions
        (id, exception_key, category, severity, entity_type, entity_id, details)
      VALUES (
        ${randomUUID()}::uuid,
        ${`gst-settlement:${bookingId}`},
        ${GST_SETTLEMENT_REVIEW_CATEGORY}, 'CRITICAL', 'booking', ${bookingId},
        ${JSON.stringify({
          reason: result.reason ?? GST_SETTLEMENT_REVIEW_REASON,
          code: result.code,
          bookingId,
        })}::jsonb
      )
      ON CONFLICT (exception_key) DO UPDATE SET
        status = 'OPEN', resolved_at = NULL, details = EXCLUDED.details
    `;
  }

  private integerConfig(
    key: string,
    fallback: number,
    minimum: number,
    maximum: number,
  ): number {
    const value = Number(this.config.get<string>(key) ?? fallback);
    if (!Number.isInteger(value) || value < minimum || value > maximum)
      throw new Error(
        `${key} must be an integer between ${minimum} and ${maximum}`,
      );
    return value;
  }

  private booleanConfig(key: string, fallback: boolean): boolean {
    const value = this.config.get<string>(key);
    if (value === undefined) return fallback;
    if (value !== "true" && value !== "false")
      throw new Error(`${key} must be true or false`);
    return value === "true";
  }

  private refundPolicy(): "MANUAL_REVIEW" {
    const value =
      this.config.get<string>("REFUND_ENTITLEMENT_POLICY") ?? "MANUAL_REVIEW";
    if (value !== "MANUAL_REVIEW")
      throw new Error(
        "Only the fail-closed MANUAL_REVIEW refund entitlement policy is approved",
      );
    return value;
  }
}
