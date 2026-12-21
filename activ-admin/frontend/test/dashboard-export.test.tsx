import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { expect, it, vi } from 'vitest';
import DashboardScreen from '../src/screens/DashboardScreen';

vi.mock('../src/apiClient', () => {
  const empty = async () => ({ items: [] });
  return { AdminApi: {
    getDashboardRevenue: async () => [{ day: '2026-12-01', customerCollectionsPaise: 12345 }],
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
    expect(click.mock.instances[0]).toHaveProperty('download', 'revenue.csv');
    const file = createObjectURL.mock.calls[0][0];
    const reader = new FileReader();
    const contents = new Promise(resolve => { reader.onload = () => resolve(reader.result); });
    reader.readAsText(file);
    expect(await contents).toContain('2026-12-01,123.45');
  } finally {
    click.mockRestore();
    vi.unstubAllGlobals();
  }
});

