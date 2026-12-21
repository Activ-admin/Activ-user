import { fireEvent, render, screen, within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import UsersScreen from '../src/screens/UsersScreen';

vi.mock('../src/apiClient', () => ({
  AdminApi: {
    getUsers: vi.fn().mockResolvedValue({ items: [{ id: 'abc', name: 'Test User' }], total: 1 }),
    getUserDetails: vi.fn().mockResolvedValue({ user: { id: 'abc', name: 'Test User', profilePhoto: 'https://example.org/test.jpg' } }),
  },
}));

it('opens either thumbnail and closes only the image preview', async () => {
  render(<UsersScreen />);
  fireEvent.click(await screen.findByText('Test User'));
  const buttons = await screen.findAllByRole('button', { name: 'Open profile image' });
  expect(buttons).toHaveLength(2);
  for (const button of buttons) {
    fireEvent.click(button);
    const dialog = screen.getByRole('dialog', { name: 'Profile image preview' });
    expect(within(dialog).getByRole('img')).toHaveAttribute('src', 'https://example.org/test.jpg');
    if (button === buttons[0]) fireEvent.keyDown(dialog, { key: 'Escape' });
    else fireEvent.click(within(dialog).getByRole('button', { name: 'Close image preview' }));
    expect(dialog).not.toHaveAttribute('open');
    expect(button).toBeInTheDocument();
  }
});
