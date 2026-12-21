import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import NotificationsScreen from '../src/screens/NotificationsScreen';
import { AdminApi } from '../src/apiClient';

vi.mock('../src/apiClient', () => ({
  AdminApi: {
    getNotificationStats: vi.fn().mockResolvedValue({}),
    getNotifications: vi.fn().mockResolvedValue({ items: [], total: 0 }),
  },
}));

it('selects a status by keyboard, applies its API value and clears it', async () => {
  render(<NotificationsScreen />);
  const filter = screen.getByRole('combobox', { name: 'Status' });
  fireEvent.click(filter);
  expect(screen.getByRole('option', { selected: true })).toHaveTextContent('All Statuses');
  fireEvent.keyDown(filter, { key: 'ArrowDown' });
  fireEvent.keyDown(filter, { key: 'Enter' });
  expect(filter).toHaveTextContent('Pending');
  expect(filter).toHaveAttribute('aria-expanded', 'false');
  fireEvent.click(screen.getByText('Apply'));
  await waitFor(() => expect(AdminApi.getNotifications).toHaveBeenCalledWith(expect.objectContaining({ status: 'PENDING' })));
  fireEvent.click(screen.getByText('Clear'));
  expect(filter).toHaveTextContent('All Statuses');
});
