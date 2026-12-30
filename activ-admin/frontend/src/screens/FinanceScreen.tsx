import { useEffect, useState } from 'react';
import { Download, RefreshCw, ShieldCheck, WalletCards } from 'lucide-react';
import { AdminApi, type FinancialLedgerReport, type FinancialOperations } from '../apiClient';
import { formatCount, formatPaise } from '../utils/finance';

type Metric = {
  label: string;
  key: keyof FinancialLedgerReport;
  tone?: 'lime' | 'blue' | 'orange' | 'purple';
  help?: string;
};

const metricGroups: Array<{ title: string; metrics: Metric[] }> = [
  {
    title: 'Customer money movement',
    metrics: [
      { label: 'Gross customer collections', key: 'grossCustomerCollections', tone: 'lime' },
      { label: 'Customer refunds', key: 'customerRefunds', tone: 'orange' },
      { label: 'Net customer collections', key: 'netCustomerCollections', tone: 'blue' },
      { label: 'Partner entitlement', key: 'partnerEntitlement', tone: 'purple', help: 'Entitlement is not an executed payout.' },
    ],
  },
  {
    title: 'ACTIV fees',
    metrics: [
      { label: 'Gross partner commission', key: 'grossPartnerCommission' },
      { label: 'Commission reversals', key: 'commissionReversals', tone: 'orange' },
      { label: 'Net partner commission', key: 'netPartnerCommission', tone: 'blue' },
      { label: 'Customer platform fees', key: 'customerPlatformFees' },
      { label: 'Gross ACTIV fee revenue', key: 'grossActivFeeRevenue', help: 'Excludes GST and is not net profit.' },
      { label: 'Adjusted ACTIV fee revenue', key: 'netActivFeeRevenue', tone: 'lime', help: 'After accounting reversals; not net profit.' },
    ],
  },
  {
    title: 'GST and adjustments',
    metrics: [
      { label: 'Commission GST', key: 'commissionGst' },
      { label: 'Platform fee GST', key: 'platformFeeGst' },
      { label: 'GST reversals', key: 'gstReversals', tone: 'orange' },
      { label: 'Net recorded GST liability', key: 'netGstLiability', tone: 'blue', help: 'Liability only; not remittance.' },
      { label: 'Pending statutory reconciliation', key: 'pendingStatutoryGstReconciliation', tone: 'orange' },
      { label: 'Platform-funded discounts', key: 'platformFundedDiscounts' },
    ],
  },
  {
    title: 'Verified expenses',
    metrics: [
      { label: 'Payment gateway expenses', key: 'gatewayExpenses', help: 'Unavailable when no verified ledger postings exist.' },
      { label: 'Payout expenses', key: 'payoutExpenses', help: 'Unavailable when no verified ledger postings exist.' },
      { label: 'TDS withholding liability', key: 'tdsWithheld', tone: 'orange', help: 'Withholding liability; not platform revenue or commission.' },
    ],
  },
];

const allMetrics = metricGroups.flatMap(group => group.metrics);

const metricValue = (report: FinancialLedgerReport, metric: Metric) => {
  if ((metric.key === 'gatewayExpenses' || metric.key === 'payoutExpenses') && report[metric.key] === '0') return 'Unavailable';
  return formatPaise(report[metric.key]);
};

const downloadLedgerCsv = (report: FinancialLedgerReport) => {
  const rows = [
    ...allMetrics.map(metric => [metric.label, report[metric.key]]),
    ['Reporting-basis residual', report.reconciliation.residualPaise],
    ...report.reconciliation.components.map(component => [component.label, component.amountPaise]),
  ];
  const csv = [['Metric', 'Paise'], ...rows]
    .map(row => row.map(value => `"${String(value).replaceAll('"', '""')}"`).join(','))
    .join('\n');
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = 'activ-ledger-report.csv';
  anchor.click();
  URL.revokeObjectURL(url);
};

export default function FinanceScreen() {
  const [report, setReport] = useState<FinancialLedgerReport | null>(null);
  const [operations, setOperations] = useState<FinancialOperations | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [operationsUnavailable, setOperationsUnavailable] = useState(false);

  const load = async () => {
    setLoading(true);
    setError(null);
    const [ledgerResult, operationsResult] = await Promise.allSettled([
      AdminApi.getFinancialLedgerReport(),
      AdminApi.getFinancialOperations(),
    ]);
    if (ledgerResult.status === 'fulfilled') setReport(ledgerResult.value);
    else {
      setReport(null);
      setError(ledgerResult.reason?.message || 'Canonical ledger reporting is unavailable.');
    }
    if (operationsResult.status === 'fulfilled') {
      setOperations(operationsResult.value);
      setOperationsUnavailable(false);
    } else {
      setOperations(null);
      setOperationsUnavailable(true);
    }
    setLoading(false);
  };

  useEffect(() => { void load(); }, []);

  const payoutModeCounts = operations?.payouts.reduce((summary, payout) => {
    if (payout.mode === 'TEST') summary.test += Number(payout.count);
    if (payout.mode === 'LIVE') summary.live += Number(payout.count);
    return summary;
  }, { test: 0, live: 0 });
  const completedSettlementModeCounts = operations?.settlements.reduce((summary, settlement) => {
    if (settlement.status !== 'COMPLETED') return summary;
    if (settlement.mode === 'TEST') summary.test += Number(settlement.count);
    if (settlement.mode === 'LIVE') summary.live += Number(settlement.count);
    return summary;
  }, { test: 0, live: 0 });

  if (loading) return <div className="loading-state">Loading canonical financial report...</div>;

  const gstComponents = report?.gstComponents ?? {
    customer: { cgst: '0', sgst: '0', igst: '0', utgst: '0' },
    partner: { cgst: '0', sgst: '0', igst: '0', utgst: '0' },
  };
  const gstClassifications = report?.gstClassifications ?? { customerB2C: '0', partnerB2B: '0', partnerB2C: '0' };

  return (
    <div className="finance-page">
      <div className="page-header">
        <div>
          <h1 className="page-title">Finance</h1>
          <p>Canonical ledger reporting and settlement status</p>
        </div>
        <div className="finance-actions">
          <button className="btn" type="button" onClick={() => void load()}><RefreshCw size={16} /> Refresh</button>
          <button className="btn btn-primary" type="button" disabled={!report} onClick={() => report && downloadLedgerCsv(report)}><Download size={16} /> Export ledger CSV</button>
        </div>
      </div>

      <div className="finance-toolbar glass-card">
        <div><strong>Ledger scope</strong><span>All available ledger history</span></div>
        <div className="finance-filter-unavailable" title="The current backend contract does not expose date parameters for ledger-report.">
          Date filtering unavailable
        </div>
      </div>

      {error && <div className="dashboard-error" role="alert">{error} No legacy revenue values are being substituted.</div>}

      {!report ? (
        <section className="glass-card finance-unavailable" role="status">
          <ShieldCheck size={28} />
          <h2>Canonical ledger data unavailable</h2>
          <p>Financial amounts are hidden until the authenticated ledger endpoint responds.</p>
        </section>
      ) : (
        <>
          <section className="finance-highlight-grid">
            <div className="glass-card finance-highlight"><WalletCards size={22} /><span>Adjusted ACTIV fee revenue</span><strong>{formatPaise(report.netActivFeeRevenue)}</strong><small>Accounting-adjusted fee revenue, excluding GST</small></div>
            <div className="glass-card finance-highlight"><WalletCards size={22} /><span>Net customer collections</span><strong>{formatPaise(report.netCustomerCollections)}</strong><small>Gross collections less processed refunds</small></div>
            <div className="glass-card finance-highlight"><WalletCards size={22} /><span>Net recorded GST liability</span><strong>{formatPaise(report.netGstLiability)}</strong><small>Liability reporting, not remittance</small></div>
          </section>
          {metricGroups.map(group => (
            <section className="finance-section" key={group.title}>
              <h2>{group.title}</h2>
              <div className="finance-metric-grid">
                {group.metrics.map(metric => (
                  <div className={`glass-card finance-metric finance-metric-${metric.tone ?? 'default'}`} key={metric.key}>
                    <span>{metric.label}</span>
                    <strong>{metricValue(report, metric)}</strong>
                    {metric.help && <small>{metric.help}</small>}
                  </div>
                ))}
              </div>
            </section>
          ))}
          <section className="finance-section">
            <h2>Dynamic GST breakdown</h2>
            <div className="finance-metric-grid">
              {[
                ['Customer CGST', gstComponents.customer.cgst], ['Customer SGST', gstComponents.customer.sgst],
                ['Customer IGST', gstComponents.customer.igst], ['Customer UTGST', gstComponents.customer.utgst],
                ['Partner CGST', gstComponents.partner.cgst], ['Partner SGST', gstComponents.partner.sgst],
                ['Partner IGST', gstComponents.partner.igst], ['Partner UTGST', gstComponents.partner.utgst],
                ['Customer B2C bookings', gstClassifications.customerB2C], ['Partner B2B bookings', gstClassifications.partnerB2B],
                ['Partner B2C bookings', gstClassifications.partnerB2C],
              ].map(([label, value]) => <div className="glass-card finance-metric" key={label}><span>{label}</span><strong>{label.includes('bookings') ? formatCount(value) : formatPaise(value)}</strong></div>)}
            </div>
          </section>
          <section className="finance-section">
            <h2>Settlement and payout status</h2>
            {operationsUnavailable ? <div className="finance-inline-unavailable">Settlement operations data unavailable.</div> : (
              <div className="finance-metric-grid">
                <div className="glass-card finance-metric"><span>Unallocated partner entitlement</span><strong>{operations ? formatPaise(operations.unallocatedPartnerEntitlementPaise) : 'Unavailable'}</strong><small>Not an executed payout</small></div>
                <div className="glass-card finance-metric"><span>Held settlement batches</span><strong>{operations ? formatCount(operations.settlementMetrics.heldCount) : 'Unavailable'}</strong><small>{operations ? formatPaise(operations.settlementMetrics.heldAmountPaise) : 'Amount unavailable'}</small></div>
                <div className="glass-card finance-metric"><span>Pending settlement batches</span><strong>{operations ? formatCount(operations.settlementMetrics.pendingCount) : 'Unavailable'}</strong><small>{operations ? formatPaise(operations.settlementMetrics.pendingAmountPaise) : 'Amount unavailable'}</small></div>
                <div className="glass-card finance-metric"><span>Processing payouts</span><strong>{operations ? formatCount(operations.payoutMetrics.processingCount) : 'Unavailable'}</strong></div>
                <div className="glass-card finance-metric"><span>Confirmed payouts</span><strong>{operations ? formatCount(operations.payoutMetrics.confirmedCount) : 'Unavailable'}</strong><small>Latest attempt per settlement batch</small></div>
                <div className="glass-card finance-metric"><span>Completed payouts</span><strong>{operations ? formatCount(operations.settlementMetrics.completedCount) : 'Unavailable'}</strong><small>{operations ? formatPaise(operations.settlementMetrics.completedAmountPaise) : 'Amount unavailable'}</small></div>
                <div className="glass-card finance-metric"><span>Failed payouts</span><strong>{operations ? formatCount(operations.payoutMetrics.failedCount) : 'Unavailable'}</strong></div>
                <div className="glass-card finance-metric"><span>Confirmed TEST payout attempts</span><strong>{payoutModeCounts ? formatCount(payoutModeCounts.test) : 'Unavailable'}</strong><small>Provider mode is TEST; excluded from LIVE totals</small></div>
                <div className="glass-card finance-metric"><span>Confirmed LIVE payout attempts</span><strong>{payoutModeCounts ? formatCount(payoutModeCounts.live) : 'Unavailable'}</strong></div>
                <div className="glass-card finance-metric"><span>Completed TEST settlement batches</span><strong>{completedSettlementModeCounts ? formatCount(completedSettlementModeCounts.test) : 'Unavailable'}</strong></div>
                <div className="glass-card finance-metric"><span>Completed LIVE settlement batches</span><strong>{completedSettlementModeCounts ? formatCount(completedSettlementModeCounts.live) : 'Unavailable'}</strong></div>
              </div>
            )}
          </section>
          {!operationsUnavailable && operations && operations.settlements.length > 0 && (
            <section className="finance-section">
              <h2>Consolidated settlement details</h2>
              <div className="finance-metric-grid">
                {operations.settlements.map((settlement) => (
                  <div className="glass-card finance-metric" key={`${settlement.status}-${settlement.provider}`}>
                    <span>{settlement.status} · {settlement.provider}</span>
                    <small>Gross partner entitlement</small>
                    <strong>{formatPaise(settlement.grossEntitlementPaise)}</strong>
                    <small>TDS {settlement.tdsRateBps == null ? 'not recorded' : `${settlement.tdsRateBps / 100}%`} · {settlement.tdsRateBps == null ? '—' : formatPaise(settlement.tdsPaise)}</small>
                    <small>Final net payout · {formatPaise(settlement.netPayoutPaise)}</small>
                    <small>Settlement amount / transferred basis · {formatPaise(settlement.amountPaise)}</small>
                  </div>
                ))}
              </div>
            </section>
          )}
          <section className="finance-section">
            <h2>Reconciliation breakdown</h2>
            <div className="finance-metric-grid">
              <div className="glass-card finance-metric finance-metric-orange"><span>Reporting-basis residual</span><strong>{formatPaise(report.reconciliation.residualPaise)}</strong><small>{report.reconciliation.basis}</small></div>
              {report.reconciliation.components.map(component => (
                <div className="glass-card finance-metric" key={component.key}><span>{component.label}</span><strong>{formatPaise(component.amountPaise)}</strong></div>
              ))}
            </div>
            <div className="finance-notes glass-card">{report.reconciliation.notes.map(note => <p key={note}>{note}</p>)}</div>
          </section>
          <section className="finance-notes glass-card">
            <h2>Reporting notes</h2>
            {(report.reportingNotes ?? []).map(note => <p key={note}>{note}</p>)}
          </section>
        </>
      )}
    </div>
  );
}
