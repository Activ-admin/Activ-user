import {render, screen, cleanup} from '@testing-library/react';
import {it, expect, afterEach} from 'vitest';
import {AuditChanges} from '../src/screens/AuditChanges';

afterEach(cleanup);
it('formats policy creation without an empty before column',()=>{
  render(<AuditChanges before={null} after={{rate_bps:500,policy_type:'PARTNER_COMMISSION',created_at:'2026-12-20T06:19:29.054Z'}}/>);
  expect(screen.queryByText('Before')).toBeNull();
  expect(screen.getByText('5.00%')).toBeVisible();
  expect(screen.getByText('Partner Commission')).toBeVisible();
  expect(screen.getByText(/11:49:29.*IST/)).toBeVisible();
});
it('compares nested values and added fields',()=>{
  render(<AuditChanges before={{rules:[{enabled:false}]}} after={{rules:[{enabled:true}],venue_id:null}}/>);
  expect(screen.getByText('Yes').closest('tr')).toHaveTextContent('No');
  expect(screen.getByText('Venue ID').closest('tr')).toHaveTextContent('Not set');
});
