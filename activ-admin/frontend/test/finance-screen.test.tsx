import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import FinanceScreen from '../src/screens/FinanceScreen';
import { AdminApi } from '../src/apiClient';

vi.mock('../src/apiClient', () => ({
  AdminApi: {
    getFinancialLedgerReport: vi.fn(),
    getFinancialOperations: vi.fn(),
  },
}));

const api = vi.mocked(AdminApi);
const report = {
  grossCustomerCollections: '440120',
  customerRefunds: '100000',
  netCustomerCollections: '340120',
  grossPartnerCommission: '40000',
  commissionReversals: '10000',
  netPartnerCommission: '30000',
  customerPlatformFees: '34000',
  platformFeeReversals: '0',
  grossActivFeeRevenue: '74000',
  netActivFeeRevenue: '64000',
  commissionGst: '7200',
  platformFeeGst: '6120',
  gstReversals: '0',
  netGstLiability: '13320',
  partnerEntitlement: '264600',
  platformFundedDiscounts: '0',
  gatewayExpenses: '0',
  payoutExpenses: '0',
  pendingStatutoryGstReconciliation: '1800',
  reconciliation: {
    residualPaise: '362200',
    basis: 'Net customer collections minus partner entitlement, adjusted ACTIV fee revenue and net GST liability.',
    components: [],
    notes: [],
  },
  reportingNotes: ['GST note'],
};

describe('FinanceScreen', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    api.getFinancialLedgerReport.mockResolvedValue(report);
    api.getFinancialOperations.mockResolvedValue({
      settlements: [{ status: 'HELD', provider: 'DISABLED', mode: 'UNKNOWN', count: '1', amountPaise: '210000' }],
      payouts: [{ status: 'CONFIRMED', provider: 'RAZORPAYX_TEST', mode: 'TEST', count: '1' }],
      settlementMetrics: { heldCount: 1, heldAmountPaise: '210000', pendingCount: 0, pendingAmountPaise: '0', processingCount: 0, processingAmountPaise: '0', completedCount: 1, completedAmountPaise: '256000', failedCount: 0, failedAmountPaise: '0' },
      payoutMetrics: { processingCount: 0, confirmedCount: 1, failedCount: 0 },
      unallocatedPartnerEntitlementPaise: '100000',
    });
  });
  afterEach(() => cleanup());

  it('renders canonical ledger amounts and operational settlement counts', async () => {
    render(<FinanceScreen />);
    expect((await screen.findAllByText('Adjusted ACTIV fee revenue')).length).toBeGreaterThan(0);
    expect(screen.getAllByText('₹640.00').length).toBeGreaterThan(0);
    expect(screen.getAllByText('₹1,000.00').length).toBeGreaterThan(0);
    expect(screen.getByText('Pending settlement batches')).toBeInTheDocument();
    expect(screen.getAllByText('1').length).toBeGreaterThan(0);
    expect(screen.getByText('Date filtering unavailable')).toBeInTheDocument();
  });

  it('does not fall back to legacy revenue when the ledger endpoint fails', async () => {
    api.getFinancialLedgerReport.mockRejectedValue(new Error('Ledger unavailable'));
    render(<FinanceScreen />);
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('No legacy revenue values are being substituted'));
    expect(screen.getByText('Canonical ledger data unavailable')).toBeInTheDocument();
    expect(screen.queryByText('Gross platform fees (pre-adjustment)')).not.toBeInTheDocument();
  });
});
