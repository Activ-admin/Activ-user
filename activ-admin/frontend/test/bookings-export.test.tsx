import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { AdminApi } from '../src/apiClient';
import BookingsScreen from '../src/screens/BookingsScreen';

vi.mock('../src/apiClient', () => ({ AdminApi: { getBookings: vi.fn() } }));
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it('downloads every page with quoted text and rupee amounts', async () => {
  const booking = { id:'1', publicCode:'ACT-1', user:{name:'A, B'}, totalPaise:'104720', status:'COMPLETED', startsAt:'2026-12-20T18:30:00Z' };
  const get = vi.mocked(AdminApi.getBookings);
  get.mockResolvedValueOnce({items:[],total:2})
    .mockResolvedValueOnce({items:[booking],total:2})
    .mockResolvedValueOnce({items:[{...booking,id:'2',publicCode:'ACT-2'}],total:2});
  const create = vi.fn().mockReturnValue('blob:bookings');
  vi.stubGlobal('URL',class extends URL { static createObjectURL = create; static revokeObjectURL = vi.fn(); });
  const click = vi.spyOn(HTMLAnchorElement.prototype,'click').mockImplementation(()=>{});
  render(<MemoryRouter><BookingsScreen /></MemoryRouter>);
  fireEvent.click(await screen.findByText('Export CSV'));
  await waitFor(()=>expect(click).toHaveBeenCalledOnce());
  expect(get).toHaveBeenCalledWith({page:2,limit:100});
  expect(click.mock.instances[0].download).toBe('bookings.csv');
  const reader = new FileReader();
  const csv = await new Promise<string>(resolve=>{
    reader.onload=()=>resolve(String(reader.result));
    reader.readAsText(create.mock.calls[0][0]);
  });
  expect(csv).toContain('"ACT-1","A, B"');
  expect(csv).toContain('21 Dec 2026');
  expect(csv).toContain('"1047.20"');
  expect(csv).toContain('ACT-2');
  get.mockRejectedValueOnce(new Error('offline'));
  fireEvent.click(screen.getByText('Export CSV'));
  expect(await screen.findByRole('alert')).toHaveTextContent('Could not export');
  expect(click).toHaveBeenCalledOnce();
});
