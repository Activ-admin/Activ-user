import { useEffect, useState } from 'react';
import { Star } from 'lucide-react';
import { AdminApi, type RatingsResponse } from '../apiClient';
import { formatIndiaDateTime } from '../utils/indiaDate';
import './RatingsScreen.css';

const limit = 15;

export default function RatingsScreen() {
  const [data, setData] = useState<RatingsResponse>({ venues: [], items: [] });
  const [venueId, setVenueId] = useState('');
  const [page, setPage] = useState(1);
  const [refresh, setRefresh] = useState(0);
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading');

  useEffect(() => {
    let active = true;
    setState('loading');
    AdminApi.getRatings({ venueId: venueId || undefined, page, limit }).then(result => {
      if (!active) return;
      if (venueId && !result.venues.some(v => v.id === venueId)) {
        setVenueId('');
        setPage(1);
        return;
      }
      if (page > 1 && !result.items.length) {
        setPage(1);
        return;
      }
      setData(result);
      setState('ready');
    }).catch(() => { if (active) setState('error'); });
    return () => { active = false; };
  }, [venueId, page, refresh]);

  const venues = new Map(data.venues.map(v => [v.id, v]));
  const selected = venues.get(venueId);
  const total = data.venues.reduce((sum, v) => sum + v.count, 0);
  const average = total ? data.venues.reduce((sum, v) => sum + v.average * v.count, 0) / total : 0;
  const count = selected?.count ?? total;
  const filters = [{ id: '', name: 'All venues', city: '', count: total, average }, ...data.venues];

  return (
    <div className="ratings-page">
      <header className="page-header">
        <div>
          <h1 className="page-title">Ratings</h1>
          <p>Published venue reviews from the user app</p>
        </div>
        <button className="btn" disabled={state === 'loading'} onClick={() => setRefresh(n => n + 1)}>Refresh</button>
      </header>
      {total > 0 && (
        <div className="rating-filters" role="group" aria-label="Filter by venue">
          {filters.map(v => (
            <button className="glass-card" key={v.id} aria-pressed={venueId === v.id}
              onClick={() => { setVenueId(v.id); setPage(1); }}>
              <strong>{v.name}{v.city && <small> · {v.city}</small>}</strong>
              <span><Star size={17} fill="currentColor" aria-hidden="true" /> {v.average.toFixed(1)} / 5
                <small>{v.count} {v.count === 1 ? 'review' : 'reviews'}</small>
              </span>
            </button>
          ))}
        </div>
      )}
      <div className="glass-card table-wrapper">
        {state === 'loading' ? <p className="rating-message" role="status">Loading ratings…</p>
          : state === 'error' ? <p className="rating-message" role="alert">Could not load ratings. Refresh to try again.</p>
          : !count ? <p className="rating-message">No published venue ratings yet.</p>
          : (
            <table>
              <thead><tr><th>Venue</th><th>User</th><th>Rating</th><th>Review</th><th>Booking</th><th>Submitted (IST)</th></tr></thead>
              <tbody>
                {data.items.map(review => {
                  const venue = venues.get(review.venueId);
                  return (
                    <tr key={review.id}>
                      <td><strong>{venue?.name ?? 'Unknown venue'}</strong><small>{venue?.city}</small></td>
                      <td>{review.userName || 'Unnamed user'}</td>
                      <td>
                        <span className="rating-stars" aria-label={review.rating + ' out of 5'}>
                          {[1,2,3,4,5].map(n => <Star key={n} size={15} aria-hidden="true"
                            fill={n <= review.rating ? 'currentColor' : 'none'} opacity={n <= review.rating ? 1 : 0.35} />)}
                        </span>
                      </td>
                      <td className="rating-comment">{review.body?.trim() || <small>No comment</small>}</td>
                      <td>{review.bookingCode}</td>
                      <td>{formatIndiaDateTime(review.createdAt)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
      </div>
      {state === 'ready' && count > limit && (
        <footer>
          <button className="btn" disabled={page === 1} onClick={() => setPage(p => p - 1)}>Previous</button>
          Page {page} of {Math.ceil(count / limit)}
          <button className="btn" disabled={page * limit >= count} onClick={() => setPage(p => p + 1)}>Next</button>
        </footer>
      )}
    </div>
  );
}
