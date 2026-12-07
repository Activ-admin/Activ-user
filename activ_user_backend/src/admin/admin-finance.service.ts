import { Injectable } from "@nestjs/common";
import { PrismaService } from "../database/prisma.service";

@Injectable()
export class AdminFinanceService {
  constructor(private readonly prisma: PrismaService) {}

  async operations() {
    const [
      workers,
      jobs,
      jobSummary,
      journal,
      settlements,
      payouts,
      exceptions,
      lastClose,
    ] = await Promise.all([
      this.prisma.$queryRaw<Array<Record<string, unknown>>>`
        SELECT worker_id, started_at, heartbeat_at, version, metadata,
          heartbeat_at > now() - interval '45 seconds' active
        FROM financial_worker_heartbeats ORDER BY heartbeat_at DESC`,
      this.prisma.$queryRaw<Array<Record<string, unknown>>>`
        SELECT job_key, status, attempt_count, next_run_at, lease_expires_at,
          last_started_at, last_succeeded_at, last_error
        FROM financial_worker_jobs ORDER BY job_key`,
      this.prisma.$queryRaw<
        Array<{
          pending: bigint;
          failed: bigint;
          stale: bigint;
          retries: bigint;
        }>
      >`
        SELECT
          count(*) FILTER (WHERE status = 'READY' AND next_run_at <= now()) pending,
          count(*) FILTER (WHERE status = 'FAILED') failed,
          count(*) FILTER (WHERE status = 'PROCESSING' AND lease_expires_at < now()) stale,
          COALESCE(sum(GREATEST(attempt_count - 1, 0)), 0)::bigint retries
        FROM financial_worker_jobs`,
      this.prisma.$queryRaw<
        Array<{
          pending_events: bigint;
          failed_events: bigint;
          ineligible_entries: bigint;
        }>
      >`
        SELECT
          (SELECT count(*) FROM financial_events WHERE status IN ('PENDING', 'PROCESSING')) pending_events,
          (SELECT count(*) FROM financial_events WHERE status = 'FAILED') failed_events,
          (SELECT count(*) FROM financial_journal_entries WHERE payout_eligible = false
            AND event_type = 'PAYMENT_CAPTURED') ineligible_entries`,
      this.prisma.$queryRaw<
        Array<{ status: string; count: bigint; amount_paise: bigint }>
      >`
        SELECT status, count(*) count, COALESCE(sum(amount_paise), 0)::bigint amount_paise
        FROM settlement_batches GROUP BY status ORDER BY status`,
      this.prisma.$queryRaw<Array<{ status: string; count: bigint }>>`
        SELECT status, count(*) count FROM payout_attempts
        GROUP BY status ORDER BY status`,
      this.prisma.$queryRaw<Array<{ severity: string; count: bigint }>>`
        SELECT severity, count(*) count FROM financial_exceptions
        WHERE status = 'OPEN' GROUP BY severity ORDER BY severity`,
      this.prisma.$queryRaw<Array<{ closed_at: Date | null }>>`
        SELECT max(closed_at) closed_at FROM venue_financial_closings`,
    ]);
    return {
      workers,
      jobs,
      jobSummary: {
        pending: (jobSummary[0]?.pending ?? 0n).toString(),
        failed: (jobSummary[0]?.failed ?? 0n).toString(),
        stale: (jobSummary[0]?.stale ?? 0n).toString(),
        retries: (jobSummary[0]?.retries ?? 0n).toString(),
      },
      ledger: {
        pendingEvents: (journal[0]?.pending_events ?? 0n).toString(),
        failedEvents: (journal[0]?.failed_events ?? 0n).toString(),
        ineligibleEntries: (journal[0]?.ineligible_entries ?? 0n).toString(),
        lastSuccessfulDailyClose: lastClose[0]?.closed_at ?? null,
      },
      settlements: settlements.map((row) => ({
        status: row.status,
        count: row.count.toString(),
        amountPaise: row.amount_paise.toString(),
      })),
      payouts: payouts.map((row) => ({
        status: row.status,
        count: row.count.toString(),
      })),
      openExceptions: exceptions.map((row) => ({
        severity: row.severity,
        count: row.count.toString(),
      })),
    };
  }
}
