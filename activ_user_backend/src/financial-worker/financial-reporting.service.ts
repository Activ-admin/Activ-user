import { Injectable } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { PrismaService } from "../database/prisma.service";

type LedgerTotals = {
  gross_customer_collections: bigint;
  customer_refunds: bigint;
  gross_partner_commission: bigint;
  commission_reversals: bigint;
  customer_platform_fees: bigint;
  platform_fee_reversals: bigint;
  commission_gst: bigint;
  platform_fee_gst: bigint;
  gst_reversals: bigint;
  net_gst_liability: bigint;
  partner_entitlement: bigint;
  platform_funded_discounts: bigint;
  gateway_expenses: bigint;
  payout_expenses: bigint;
};

function paise(value: bigint): string {
  return value.toString();
}

/** Reports ledger meaning, not raw signed account totals. */
@Injectable()
export class FinancialReportingService {
  constructor(private readonly prisma: PrismaService) {}

  async ledgerReport() {
    const rows = await this.prisma.$queryRaw<LedgerTotals[]>(Prisma.sql`
      SELECT
        COALESCE(sum(p.amount_paise) FILTER (WHERE j.event_type = 'PAYMENT_CAPTURED'
          AND p.account = 'CUSTOMER_COLLECTION'), 0)::bigint gross_customer_collections,
        COALESCE(-sum(p.amount_paise) FILTER (WHERE j.event_type = 'REFUND_PROCESSED'
          AND p.account = 'CUSTOMER_COLLECTION'), 0)::bigint customer_refunds,
        COALESCE(-sum(p.amount_paise) FILTER (WHERE j.event_type = 'PAYMENT_CAPTURED'
          AND p.account = 'PARTNER_COMMISSION'), 0)::bigint gross_partner_commission,
        COALESCE(sum(p.amount_paise) FILTER (WHERE j.event_type = 'CANCELLATION_ADJUSTMENT'
          AND p.account = 'PARTNER_COMMISSION'), 0)::bigint commission_reversals,
        COALESCE(-sum(p.amount_paise) FILTER (WHERE j.event_type = 'PAYMENT_CAPTURED'
          AND p.account = 'CUSTOMER_PLATFORM_FEE'), 0)::bigint customer_platform_fees,
        COALESCE(sum(p.amount_paise) FILTER (WHERE j.event_type = 'CANCELLATION_ADJUSTMENT'
          AND p.account = 'CUSTOMER_PLATFORM_FEE'), 0)::bigint platform_fee_reversals,
        COALESCE(sum(p.amount_paise) FILTER (WHERE p.account = 'GST_ON_PARTNER_COMMISSION'), 0)::bigint commission_gst,
        COALESCE(-sum(p.amount_paise) FILTER (WHERE p.account = 'GST_ON_PLATFORM_FEE'), 0)::bigint platform_fee_gst,
        COALESCE(-sum(p.amount_paise) FILTER (WHERE j.event_type = 'CANCELLATION_ADJUSTMENT'
          AND p.account IN ('GST_ON_PARTNER_COMMISSION', 'GST_ON_PLATFORM_FEE')), 0)::bigint gst_reversals,
        COALESCE(sum(CASE
          WHEN p.account = 'GST_ON_PARTNER_COMMISSION' THEN p.amount_paise
          WHEN p.account = 'GST_ON_PLATFORM_FEE' THEN -p.amount_paise
          ELSE 0
        END), 0)::bigint net_gst_liability,
        COALESCE(-sum(p.amount_paise) FILTER (WHERE p.account = 'PARTNER_ENTITLEMENT'), 0)::bigint partner_entitlement,
        COALESCE(sum(p.amount_paise) FILTER (WHERE p.account = 'PLATFORM_DISCOUNT_FUNDING'), 0)::bigint platform_funded_discounts,
        COALESCE(sum(p.amount_paise) FILTER (WHERE p.account = 'GATEWAY_EXPENSE'), 0)::bigint gateway_expenses,
        COALESCE(sum(p.amount_paise) FILTER (WHERE p.account = 'PAYOUT_EXPENSE'), 0)::bigint payout_expenses
      FROM financial_journal_entries j
      JOIN financial_postings p ON p.journal_entry_id = j.id
    `);
    const pending = await this.prisma.$queryRaw<Array<{ pending: bigint }>>(Prisma.sql`
      SELECT COALESCE(sum((b.financial_snapshot->'gst'->'partnerCommission'->>'totalPaise')::bigint), 0)::bigint pending
      FROM financial_events e JOIN bookings b ON b.id = e.booking_id
      WHERE e.event_type = 'CANCELLATION_ADJUSTMENT' AND e.status <> 'PROCESSED'
        AND (b.financial_snapshot->'gst'->'partnerCommission'->>'totalPaise') IS NOT NULL
        AND NOT EXISTS (
          SELECT 1 FROM financial_journal_entries j
          WHERE j.source_event_key = e.source_event_key || ':commission-gst-reversal'
        )
    `);
    const row = rows[0] ?? ({} as LedgerTotals);
    const grossCommission = row.gross_partner_commission ?? 0n;
    const commissionReversals = row.commission_reversals ?? 0n;
    const platformFees = row.customer_platform_fees ?? 0n;
    const platformReversals = row.platform_fee_reversals ?? 0n;
    const grossCollections = row.gross_customer_collections ?? 0n;
    const refunds = row.customer_refunds ?? 0n;
    return {
      grossCustomerCollections: paise(grossCollections),
      customerRefunds: paise(refunds),
      netCustomerCollections: paise(grossCollections - refunds),
      grossPartnerCommission: paise(grossCommission),
      commissionReversals: paise(commissionReversals),
      netPartnerCommission: paise(grossCommission - commissionReversals),
      customerPlatformFees: paise(platformFees),
      platformFeeReversals: paise(platformReversals),
      grossActivFeeRevenue: paise(grossCommission + platformFees),
      netActivFeeRevenue: paise(grossCommission - commissionReversals + platformFees - platformReversals),
      commissionGst: paise(row.commission_gst ?? 0n),
      platformFeeGst: paise(row.platform_fee_gst ?? 0n),
      gstReversals: paise(row.gst_reversals ?? 0n),
      netGstLiability: paise(row.net_gst_liability ?? 0n),
      partnerEntitlement: paise(row.partner_entitlement ?? 0n),
      platformFundedDiscounts: paise(row.platform_funded_discounts ?? 0n),
      gatewayExpenses: paise(row.gateway_expenses ?? 0n),
      payoutExpenses: paise(row.payout_expenses ?? 0n),
      pendingStatutoryGstReconciliation: paise(pending[0]?.pending ?? 0n),
      reportingNotes: [
        "GST_ON_PLATFORM_FEE is sign-normalized by account semantics; ABS is not used.",
        "PARTNER_GROSS is a balancing account and is not ACTIV revenue.",
        "Amounts exclude unrecorded gateway and payout expenses.",
      ],
    };
  }
}
