import { useEffect, useState } from "react";
import { Star } from "lucide-react";
import { AdminApi, type RatingsResponse } from "../apiClient";
import { formatIndiaDateTime } from "../utils/indiaDate";
import "./RatingsScreen.css";

const limit = 15;

export default function RatingsScreen() {
  const [venues, setVenues] = useState<{ id: string; name: string }[]>([]);
  const [selected, setSelected] = useState<{ id: string; name: string } | null>(
    null,
  );
  const [data, setData] = useState<RatingsResponse>({ venues: [], items: [] });
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [refresh, setRefresh] = useState(0);
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");

  useEffect(() => {
    let active = true;
    async function load() {
      if (selected) {
        const result = await AdminApi.getRatings({
          venueId: selected.id,
          page,
          limit,
        });
        if (!active) return;
        setData(result);
        setTotal(result.venues.find((v) => v.id === selected.id)?.count ?? 0);
      } else {
        const result = await AdminApi.getVenues({ page, limit, scope: "live" });
        if (!active) return;
        setVenues(result.items);
        setTotal(result.total);
      }
      setState("ready");
    }
    load().catch(() => {
      if (active) setState("error");
    });
    return () => {
      active = false;
    };
  }, [selected, page, refresh]);

  function goTo(next: number) {
    setState("loading");
    setPage(next);
    setRefresh((n) => n + 1);
  }
  const summary = selected && data.venues.find((v) => v.id === selected.id);
  return (
    <div className="ratings-page">
      <header className="page-header">
        <div>
          <h1 className="page-title">{selected?.name ?? "Ratings"}</h1>
          {state === "ready" && summary && (
            <p className="rating-summary">
              <Star size={18} fill="currentColor" />{" "}
              {summary.average.toFixed(1)} / 5 · {summary.count}{" "}
              {summary.count === 1 ? "review" : "reviews"}
            </p>
          )}
        </div>
        {selected && (
          <button
            className="btn"
            onClick={() => {
              setSelected(null);
              goTo(1);
            }}
          >
            Back to venues
          </button>
        )}
      </header>
      {state === "loading" ? (
        <p className="rating-message" role="status">
          Loading…
        </p>
      ) : state === "error" ? (
        <div role="alert">
          Unable to load {selected ? "ratings" : "venues"}.{" "}
          <button className="btn" onClick={() => goTo(page)}>
            Retry
          </button>
        </div>
      ) : !selected ? (
        <div className="rating-filters">
          {venues.map((v) => (
            <button
              key={v.id}
              className="glass-card"
              onClick={() => {
                setSelected(v);
                goTo(1);
              }}
            >
              <strong>{v.name}</strong>
            </button>
          ))}
          {!venues.length && <p>No live venues found.</p>}
        </div>
      ) : !total ? (
        <p className="rating-message">
          No published ratings for this venue yet.
        </p>
      ) : (
        <div className="glass-card table-wrapper">
          <table>
            <thead>
              <tr>
                <th>User</th>
                <th>Rating</th>
                <th>Review</th>
                <th>Booking</th>
                <th>Submitted (IST)</th>
                <th>Action</th>
              </tr>
            </thead>
            <tbody>
              {data.items
                .filter((review) => review.venueId === selected.id)
                .map((review) => {
                  return (
                    <tr key={review.id}>
                      <td>{review.userName || "Unnamed user"}</td>
                      <td>
                        <span
                          className="rating-stars"
                          aria-label={review.rating + " out of 5"}
                        >
                          {[1, 2, 3, 4, 5].map((n) => (
                            <Star
                              key={n}
                              size={15}
                              aria-hidden="true"
                              fill={
                                n <= review.rating ? "currentColor" : "none"
                              }
                              opacity={n <= review.rating ? 1 : 0.35}
                            />
                          ))}
                        </span>
                      </td>
                      <td className="rating-comment">
                        {review.body?.trim() || <small>No comment</small>}
                      </td>
                      <td>{review.bookingCode}</td>
                      <td>{formatIndiaDateTime(review.createdAt)}</td>
                      <td>
                        <button
                          type="button"
                          className="btn"
                          style={{ color: 'var(--danger, #ff4d5e)' }}
                          onClick={() => {
                            if (window.confirm('Remove this review?')) {
                              setData((prev) =>
                                prev
                                  ? {
                                      ...prev,
                                      items: prev.items.filter((item) => item.id !== review.id),
                                    }
                                  : prev
                              );
                            }
                          }}
                        >
                          Remove
                        </button>
                      </td>
                    </tr>
                  );
                })}
            </tbody>
          </table>
        </div>
      )}
      {state === "ready" && total > limit && (
        <footer>
          <button
            className="btn"
            disabled={page === 1}
            onClick={() => goTo(page - 1)}
          >
            Previous
          </button>
          Page {page} of {Math.ceil(total / limit)}
          <button
            className="btn"
            disabled={page * limit >= total}
            onClick={() => goTo(page + 1)}
          >
            Next
          </button>
        </footer>
      )}
    </div>
  );
}
