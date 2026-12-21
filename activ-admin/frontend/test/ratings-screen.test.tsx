import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import RatingsScreen from '../src/screens/RatingsScreen';
import { AdminApi } from '../src/apiClient';

vi.mock('../src/apiClient', () => ({
  AdminApi: {
    getVenues: vi.fn().mockResolvedValue({items:[{id:'a',name:'Arena'},{id:'b',name:'Club'}],total:2}),
    getRatings: vi.fn().mockResolvedValue({
      venues:[{id:'a',name:'Arena',average:4,count:1}],
      items:['a','b'].map(id=>({id,venueId:id,rating:4,body:'Review '+id,createdAt:'2026-12-01T12:00:00Z'}))
    })
  }
}));
afterEach(cleanup);

it('shows only venue names until selected and isolates reviews by venue', async () => {
  render(<RatingsScreen />);
  const venue = await screen.findByRole('button',{name:'Arena'});
  expect(AdminApi.getVenues).toHaveBeenCalledWith({page:1,limit:15,scope:'live'});
  expect(AdminApi.getRatings).not.toHaveBeenCalled();
  expect(screen.queryByRole('table')).toBeNull();
  fireEvent.click(venue);
  expect(await screen.findByText('Review a')).toBeVisible();
  expect(screen.queryByText('Review b')).toBeNull();
  expect(screen.getByText(/4.0 \/ 5/)).toBeVisible();
  fireEvent.click(screen.getByText('Back to venues'));
  fireEvent.click(await screen.findByRole('button',{name:'Club'}));
  expect(await screen.findByText(/No published ratings/)).toBeVisible();
  expect(screen.queryByRole('table')).toBeNull();
});
