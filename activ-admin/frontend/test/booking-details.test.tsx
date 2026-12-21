import { render, screen, fireEvent, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { expect, it, vi } from 'vitest';
import BookingsScreen from '../src/screens/BookingsScreen';

vi.mock('../src/apiClient', () => ({
  AdminApi: {
    getBookings: vi.fn().mockResolvedValue({items:[{id:'internal', publicCode:'ACT-42',status:'CANCELLED'}],total:1}),
    getBookingDetails: vi.fn().mockResolvedValue({
      id:'internal',publicCode:'ACT-42',status:'CANCELLED',createdAt:'2026-12-01T01:00:00Z',
      user:{name:'Customer A'},slot:{startsAt:'2026-12-21T11:00:00Z',endsAt:'2026-12-21T12:00:00Z', facility:{name:'Court',venue:{name:'Arena'}}},
      totalPaise:'110000',subtotalPaise:'110000',payments:[{id:'internal-payment',status:'CAPTURED',providerPaymentId:'pay_123',amountPaise:'110000'}],
      refunds:['PROCESSED','PENDING','FAILED'].map((status,i)=>({id:status,status,amountPaise:10000*(i+1)}))
    })
  }
}));

it('shows operational booking details and only counts processed refunds',async()=>{
  render(<MemoryRouter><BookingsScreen /></MemoryRouter>);
  fireEvent.click(await screen.findByText('ACT-42'));
  const modal=within(screen.getByRole('dialog'));
  expect(await modal.findByText('Arena')).toBeVisible();
  for(const value of ['Court','Customer A','60 min','pay_123','Manage Refund']) expect(modal.getByText(value)).toBeVisible();
  expect(modal.getByText('Refunded').parentElement).toHaveTextContent('100.00');
  expect(modal.queryByText(/internal|Policy version|Email|Device Information|Coupon/)).toBeNull();
});
