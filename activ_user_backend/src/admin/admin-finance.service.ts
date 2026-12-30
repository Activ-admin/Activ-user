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
      unallocated,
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
        Array<{
          status: string; provider: string; count: bigint; amount_paise: bigint;
          gross_entitlement_paise: bigint; tds_rate_bps: number | null;
          tds_paise: bigint; net_payout_paise: bigint;
        }>
      >`
        SELECT status, provider, count(*) count,
          COALESCE(sum(amount_paise), 0)::bigint amount_paise,
          COALESCE(sum(gross_entitlement_paise), 0)::bigint gross_entitlement_paise,
          max(tds_rate_bps)::int tds_rate_bps,
          COALESCE(sum(tds_paise), 0)::bigint tds_paise,
          COALESCE(sum(net_payout_paise), 0)::bigint net_payout_paise
        FROM settlement_batches GROUP BY status, provider ORDER BY status, provider`,
      this.prisma.$queryRaw<Array<{ status: string; provider: string; count: bigint }>>`
        WITH latest_attempt AS (
          SELECT DISTINCT ON (batch_id) status, provider, batch_id
          FROM payout_attempts
          ORDER BY batch_id, attempt_number DESC, updated_at DESC
        )
        SELECT status, provider, count(*) count FROM latest_attempt
        GROUP BY status, provider ORDER BY status, provider`,
      this.prisma.$queryRaw<Array<{ severity: string; count: bigint }>>`
        SELECT severity, count(*) count FROM financial_exceptions
        WHERE status = 'OPEN' GROUP BY severity ORDER BY severity`,
      this.prisma.$queryRaw<Array<{ closed_at: Date | null }>>`
        SELECT max(closed_at) closed_at FROM venue_financial_closings`,
      this.prisma.$queryRaw<Array<{ amount_paise: bigint }>>`
        WITH capture_entitlements AS (
          SELECT j.id, GREATEST(-COALESCE(sum(p.amount_paise) FILTER (WHERE p.account = 'PARTNER_ENTITLEMENT'), 0), 0)::bigint entitlement
          FROM financial_journal_entries j
          JOIN financial_postings p ON p.journal_entry_id = j.id
          WHERE j.event_type = 'PAYMENT_CAPTURED' AND j.payout_eligible = true
            AND NOT EXISTS (
              SELECT 1 FROM financial_journal_entries cancellation
              WHERE cancellation.booking_id = j.booking_id
                AND cancellation.event_type = 'CANCELLATION_ADJUSTMENT'
            )
          GROUP BY j.id
        ), allocated AS (
          SELECT journal_entry_id, COALESCE(sum(amount_paise), 0)::bigint amount_paise
          FROM settlement_allocations WHERE recovered_at IS NULL GROUP BY journal_entry_id
        )
        SELECT COALESCE(sum(GREATEST(c.entitlement - COALESCE(a.amount_paise, 0), 0)), 0)::bigint amount_paise
        FROM capture_entitlements c LEFT JOIN allocated a ON a.journal_entry_id = c.id`,
    ]);
    const payoutMetrics = payouts.reduce((summary, row) => {
      const count = Number(row.count);
      if (row.status === 'PROCESSING') summary.processingCount += count;
      if (row.status === 'CONFIRMED') summary.confirmedCount += count;
      if (['FAILED', 'EXCEPTION'].includes(row.status)) summary.failedCount += count;
      return summary;
    }, { processingCount: 0, confirmedCount: 0, failedCount: 0 });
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
        provider: row.provider,
        mode: row.provider.endsWith('_TEST') ? 'TEST' : row.provider.endsWith('_LIVE') ? 'LIVE' : 'UNKNOWN',
        count: row.count.toString(),
        amountPaise: row.amount_paise.toString(),
        grossEntitlementPaise: row.gross_entitlement_paise.toString(),
        tdsRateBps: row.tds_rate_bps,
        tdsPaise: row.tds_paise.toString(),
        netPayoutPaise: row.net_payout_paise.toString(),
      })),
      payouts: payouts.map((row) => ({
        status: row.status,
        provider: row.provider,
        mode: row.provider.endsWith('_TEST') ? 'TEST' : row.provider.endsWith('_LIVE') ? 'LIVE' : 'UNKNOWN',
        count: row.count.toString(),
      })),
      settlementMetrics: settlements.reduce((summary, row) => {
        const count = Number(row.count);
        const amountPaise = row.amount_paise.toString();
        const key = row.status === 'HELD' ? 'held' : row.status === 'COMPLETED' ? 'completed' : row.status === 'PROCESSING' ? 'processing' : row.status === 'FAILED' ? 'failed' : ['PENDING', 'READY'].includes(row.status) ? 'pending' : null;
        if (key) {
          const countKey = `${key}Count`;
          summary[countKey] = Number(summary[countKey]) + count;
          summary[`${key}AmountPaise`] = (BigInt(summary[`${key}AmountPaise`]) + BigInt(amountPaise)).toString();
        }
        return summary;
      }, {
        heldCount: 0, heldAmountPaise: '0', pendingCount: 0, pendingAmountPaise: '0',
        processingCount: 0, processingAmountPaise: '0', completedCount: 0, completedAmountPaise: '0',
        failedCount: 0, failedAmountPaise: '0',
      } as Record<string, number | string>),
      unallocatedPartnerEntitlementPaise: (unallocated[0]?.amount_paise ?? 0n).toString(),
      payoutMetrics,
      openExceptions: exceptions.map((row) => ({
        severity: row.severity,
        count: row.count.toString(),
      })),
    };
  }
}
