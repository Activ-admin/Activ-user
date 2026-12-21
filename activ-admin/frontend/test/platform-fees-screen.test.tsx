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

  it('clears a scheduled date without publishing or closing the fee editor', async () => {
    render(<PlatformFeesScreen />);
    fireEvent.click(await screen.findByRole('button', { name: 'Manage' }));
    const date = screen.getByLabelText('Effective from');
    fireEvent.click(date);
    fireEvent.click(screen.getByText('Apply'));
    expect(date).not.toHaveTextContent('Immediately');
    fireEvent.click(date);
    fireEvent.click(screen.getByText('Clear'));
    expect(date).toHaveTextContent('Immediately');
    expect(screen.getByRole('dialog')).toHaveTextContent('Manage platform fee');
    expect(api.publishPlatformFee).not.toHaveBeenCalled();
  });

  it('shows the venue list loading state and then the current rate', async () => {
    render(<PlatformFeesScreen />);
    expect(screen.getByText('Loading venues…')).toBeInTheDocument();
    expect(await screen.findByText('Arena')).toBeVisible();
    expect(screen.getByText('5.00% · VENUE')).toBeVisible();
  });

  it('blocks invalid rates and keeps the draft when publishing fails', async () => {
    api.publishPlatformFee.mockRejectedValueOnce(new Error('Publish failed'));
    render(<PlatformFeesScreen />);
    fireEvent.click(await screen.findByRole('button', { name: 'Manage' }));
    const rate = screen.getByLabelText('Customer platform fee (%)');
    const reason = screen.getByLabelText('Reason for change');
    const submit = screen.getByRole('button', { name: 'Save and publish' });
    fireEvent.change(reason, { target: { value: 'Policy update' } });
    fireEvent.change(rate, { target: { value: '101' } });
    fireEvent.click(submit);
    expect(rate).toBeInvalid();
    expect(api.publishPlatformFee).not.toHaveBeenCalled();
    fireEvent.change(rate, { target: { value: '4.25' } });
    fireEvent.click(submit);
    expect(await screen.findByRole('alert')).toHaveTextContent('Publish failed');
    expect(reason).toHaveValue('Policy update');
    expect(rate).toHaveValue(4.25);
  });

  it('opens the selected venue in a dialog and discards drafts on close', async () => {
    api.getPlatformFees.mockResolvedValueOnce({ items: [
      { id: 'one', name: 'North' }, { id: 'two', name: 'South' },
    ], total: 2 });
    render(<PlatformFeesScreen />);
    const buttons = await screen.findAllByRole('button', { name: 'Manage' });
    fireEvent.click(buttons[0]);
    expect(screen.getByRole('dialog')).toHaveTextContent('North');
    fireEvent.change(screen.getByLabelText('Reason for change'), { target: { value: 'draft' } });
    fireEvent.click(screen.getByLabelText('Effective from'));
    fireEvent.click(screen.getByRole('button', {name: 'Next month'}));
    fireEvent.click(screen.getByRole('button', {name: /^10 [A-Za-z]+ [0-9]{4}$/}));
    fireEvent.change(screen.getByLabelText('Hour'), {target: {value: '12'}});
    fireEvent.change(screen.getByLabelText('Minute'), {target: {value: '00'}});
    fireEvent.click(screen.getByRole('button', {name: 'PM'}));
    fireEvent.click(screen.getByRole('button', {name: 'Apply'}));
    expect(screen.getByLabelText('Effective from')).toHaveTextContent(/12:00 pm/i);
    expect(api.publishPlatformFee).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(buttons[1]);
    expect(screen.getByRole('dialog')).toHaveTextContent('South');
    expect(screen.getByLabelText('Reason for change')).toHaveValue('');
    expect(screen.getByLabelText('Effective from')).toHaveTextContent('Immediately');
    fireEvent.click(screen.getByRole('dialog'));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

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
    expect(await screen.findByRole('status')).toHaveTextContent('Platform fee published');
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
