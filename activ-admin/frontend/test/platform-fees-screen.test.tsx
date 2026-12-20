import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import PlatformFeesScreen from '../src/screens/PlatformFeesScreen';
import { AdminApi } from '../src/apiClient';

vi.mock('../src/apiClient', () => ({
  AdminApi: {
    getPlatformFees: vi.fn(),
    getPlatformFeeHistory: vi.fn(),
    getPlatformFeePreview: vi.fn(),
    publishPlatformFee: vi.fn(),
    resetPlatformFee: vi.fn(),
  },
}));

const api = vi.mocked(AdminApi);

describe('User Admin platform fees', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    api.getPlatformFees.mockResolvedValue({ data: { data: { items: [{ id: 'venue-1', name: 'Arena', publicReference: 'ARENA-1', cityCode: 'BLR', partner: { legalName: 'Partner' }, current: { rateBps: 500, scope: 'VENUE' } }] } } } as any);
    api.getPlatformFeeHistory.mockResolvedValue({ data: { data: [] } } as any);
    api.getPlatformFeePreview.mockResolvedValue({ data: { data: { customerPlatformFee: { rateBps: 500, scope: 'VENUE' } } } } as any);
  });
  afterEach(() => cleanup());

  it('renders only the User Platform Fee administration surface', async () => {
    render(<PlatformFeesScreen />);
    expect(await screen.findByRole('heading', { name: 'User Platform Fee' })).toBeInTheDocument();
    expect(screen.getByText('Venue platform fees')).toBeInTheDocument();
    expect(screen.getByText('Public reference')).toBeInTheDocument();
    expect(screen.queryByText(/Partner commission/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/PARTNER_COMMISSION/i)).not.toBeInTheDocument();
  });

  it('publishes a customer platform fee with an explicit zero rate and reason', async () => {
    render(<PlatformFeesScreen />);
    fireEvent.click(await screen.findByRole('button', { name: 'Manage' }));
    await screen.findByLabelText('Customer platform fee (%)');
    fireEvent.change(screen.getByLabelText('Customer platform fee (%)'), { target: { value: '0' } });
    fireEvent.change(screen.getByLabelText('Reason for change'), { target: { value: 'Zero fee approved' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save and publish' }));
    await waitFor(() => expect(api.publishPlatformFee).toHaveBeenCalledWith('venue-1', expect.objectContaining({ rateBps: 0, reason: 'Zero fee approved' })));
  });

  it('searches by venue/reference/city/partner and renders the effective preview', async () => {
    render(<PlatformFeesScreen />);
    const search = (await screen.findAllByPlaceholderText('Venue, reference, city or partner'))[0];
    fireEvent.change(search, { target: { value: 'ARENA-1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    await waitFor(() => expect(api.getPlatformFees).toHaveBeenCalledWith({ search: 'ARENA-1' }));
    fireEvent.click(screen.getByRole('button', { name: 'Manage' }));
    expect(await screen.findByText(/Effective policy preview: 5\.00% · VENUE/)).toBeInTheDocument();
    expect(api.getPlatformFeeHistory).toHaveBeenCalledWith('venue-1');
    expect(api.getPlatformFeePreview).toHaveBeenCalledWith('venue-1');
  });

  it('resets a venue override and requires an audit reason', async () => {
    api.resetPlatformFee.mockResolvedValue({ data: { data: {} } } as any);
    render(<PlatformFeesScreen />);
    fireEvent.click(await screen.findByRole('button', { name: 'Manage' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Reset to inherited' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Reason is required');
    fireEvent.change(screen.getByLabelText('Reason for change'), { target: { value: 'Remove venue override' } });
    fireEvent.click(screen.getByRole('button', { name: 'Reset to inherited' }));
    await waitFor(() => expect(api.resetPlatformFee).toHaveBeenCalledWith('venue-1', { mode: 'current', reason: 'Remove venue override' }));
  });

  it('surfaces API errors without exposing another policy configuration', async () => {
    api.getPlatformFees.mockRejectedValueOnce(new Error('Service unavailable'));
    render(<PlatformFeesScreen />);
    expect(await screen.findByRole('alert')).toHaveTextContent('Service unavailable');
    expect(screen.queryByLabelText(/partner commission/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/PARTNER_COMMISSION/i)).not.toBeInTheDocument();
  });
});
