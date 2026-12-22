import { fireEvent, render, screen } from '@testing-library/react';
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
    getDashboardBookings: async () => [],
    getBookings: empty, getUsers: empty, getVenues: empty, getRefunds: empty, getSupportTickets: empty,
  } };
});

it('downloads daily dashboard collections in rupees', async () => {
  const createObjectURL = vi.fn((_file: Blob) => 'blob:revenue');
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  vi.stubGlobal('URL', class extends URL {
    static createObjectURL = createObjectURL;
    static revokeObjectURL = vi.fn();
  });
  try {
    render(<MemoryRouter><DashboardScreen /></MemoryRouter>);
    fireEvent.click(await screen.findByText('Export CSV'));
    expect(screen.getAllByRole('button', { name: /export/i })).toHaveLength(1);
    expect(click).toHaveBeenCalledTimes(1);
    expect(click.mock.instances[0]).toHaveProperty('download', 'revenue.csv');
    const file = createObjectURL.mock.calls[0][0];
    const reader = new FileReader();
    const contents = new Promise(resolve => { reader.onload = () => resolve(reader.result); });
    reader.readAsText(file);
    expect(file.type).toBe('text/csv;charset=utf-8');
    expect(await contents).toBe([
      'Date,Customer collections after processed refunds (INR)',
      '2026-12-01,123.45',
      '2026-12-02,0.00',
      '2026-12-03,1050.01',
    ].join('\r\n'));
  } finally {
    click.mockRestore();
    vi.unstubAllGlobals();
  }
});

