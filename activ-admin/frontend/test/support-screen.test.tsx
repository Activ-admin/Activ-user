import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import SupportScreen from '../src/screens/SupportScreen';

const ticket = {
  id: '1', subject: 'Question', message: 'Help please', user: { name: 'Alex' },
  status: 'OPEN', createdAt: '2026-12-01T12:00:00Z', updatedAt: '2026-12-01T12:00:00Z',
};
let booking: { publicCode: string; status: string } | null;
vi.mock('../src/apiClient', () => ({
  AdminApi: {
    getSupportTickets: async () => ({ items: [ticket], total: 1 }),
    getSupportTicket: async () => ({ ...ticket, booking }),
  },
}));
afterEach(cleanup);

it.each([
  [null, 'Not applicable'],
  [{ publicCode: 'ABC', status: 'CONFIRMED' }, 'CONFIRMED'],
] as const)('shows full-page details for booking %j', async (linked, expected) => {
  booking = linked;
  render(<SupportScreen />);
  fireEvent.click(await screen.findByText('Question'));
  await screen.findByText(expected);
  expect(screen.queryByRole('table')).toBeNull();
  expect(screen.queryByRole('dialog')).toBeNull();
  fireEvent.click(screen.getByText('Back to tickets'));
  expect(screen.getByRole('table')).toBeTruthy();
});
