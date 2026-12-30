import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { expect, it, vi } from 'vitest';
import DashboardScreen from '../src/screens/DashboardScreen';

vi.mock('../src/apiClient', () => {
  const empty = async () => ({ items: [] });
  return { AdminApi: {
    getDashboardRevenue: async () => [
      { day: '2026-12-01T00:00:00.000Z', customerCollectionsPaise: '12345', grossPlatformFeesPaise: '500' },
      { day: '2026-12-02', customerCollectionsPaise: '0' },
      { day: '2026-12-03', customerCollectionsPaise: '105001' },
    ],
    getDashboardOverview: async () => ({}),
    getFinancialLedgerReport: async () => ({
      grossCustomerCollections: '0',
      netActivFeeRevenue: '0',
      customerRefunds: '0',
    }),
    getDashboardBookings: async () => [],
    getBookings: empty, getUsers: empty, getVenues: empty, getRefunds: empty, getSupportTickets: empty,
  } };
});

it('links the dashboard to canonical finance reporting', async () => {
  render(<MemoryRouter><DashboardScreen /></MemoryRouter>);
  expect(await screen.findByRole('link', { name: 'Open Finance' })).toHaveAttribute('href', '/finance');
  expect(screen.queryByText('Export CSV')).not.toBeInTheDocument();
});

