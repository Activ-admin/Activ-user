import { type FormEvent, useEffect, useRef, useState } from "react";
import { AdminApi } from "../apiClient";

import "./PlatformFeesScreen.css";

const unwrap = (response: any) =>
  response?.data?.data ?? response?.data ?? response;

export default function PlatformFeesScreen() {
  const [items, setItems] = useState<any[]>([]);
  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState<any | null>(null);
  const [rate, setRate] = useState("");
  const [effectiveFrom, setEffectiveFrom] = useState("");
  const [reason, setReason] = useState("");
  const [history, setHistory] = useState<any[]>([]);
  const [preview, setPreview] = useState<any | null>(null);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [loadingPolicy, setLoadingPolicy] = useState(false);
  const [saving, setSaving] = useState(false);

  const dialog = useRef<HTMLDialogElement>(null);
  const revision = useRef(0);
  const close = () => {
    if (saving) return;
    revision.current++;
    dialog.current?.close();
    setSelected(null);
    setError("");
    setStatus("");
  };
  useEffect(() => {
    if (selected && !dialog.current?.open) dialog.current?.showModal();
  }, [selected]);

  const load = async () => {
    setLoading(true);
    try {
      const result = unwrap(
        await AdminApi.getPlatformFees({ search: search || undefined }),
      );
      setItems(result?.items ?? []);
      setError("");
      return result?.items ?? [];
    } catch (err: any) {
      setError(err?.message || "Could not load platform fees");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const choose = async (venue: any) => {
    const request = ++revision.current;
    setLoadingPolicy(true);
    setSelected(venue);
    setEffectiveFrom("");
    setReason("");
    setError("");
    setHistory([]);
    setPreview(null);
    setRate(
      venue.current ? String((venue.current.rateBps / 100).toFixed(2)) : "0",
    );
    try {
      const [historyResult, previewResult] = await Promise.all([
        AdminApi.getPlatformFeeHistory(venue.id),
        AdminApi.getPlatformFeePreview(venue.id),
      ]);
      if (request !== revision.current) return;
      setHistory(unwrap(historyResult) ?? []);
      setPreview(unwrap(previewResult));
    } catch (err: any) {
      if (request === revision.current)
        setError(err?.message || "Could not load revision history");
    } finally {
      if (request === revision.current) setLoadingPolicy(false);
    }
  };

  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (!selected) return;
    const rateBps = Math.round(Number(rate) * 100);
    if (!Number.isInteger(rateBps) || rateBps < 0 || rateBps > 10000)
      return setError("Enter a percentage from 0 to 100");
    if (!reason.trim()) return setError("Reason is required");
    setStatus("");
    setError("");
    setSaving(true);
    try {
      await AdminApi.publishPlatformFee(selected.id, {
        rateBps,
        effectiveFrom: effectiveFrom
          ? new Date(effectiveFrom).toISOString()
          : undefined,
        reason: reason.trim(),
      });
      setStatus("Platform fee published");
      setReason("");
      const rows = await load();
      if (rows)
        await choose(
          rows.find((row: any) => row.id === selected.id) ?? selected,
        );
    } catch (err: any) {
      setError(err?.message || "Could not publish platform fee");
    } finally {
      setSaving(false);
    }
  };

  const reset = async () => {
    if (!selected || !reason.trim()) return setError("Reason is required");
    setStatus("");
    setError("");
    setSaving(true);
    try {
      await AdminApi.resetPlatformFee(selected.id, {
        mode: "current",
        reason: reason.trim(),
      });
      setStatus("Venue override reset to inherited policy");
      setReason("");
      const rows = await load();
      if (rows)
        await choose(
          rows.find((row: any) => row.id === selected.id) ?? selected,
        );
    } catch (err: any) {
      setError(err?.message || "Could not reset platform fee");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fees-page">
      <div className="page-header">
        <div>
          <h1 className="page-title">User Platform Fee</h1>
          <p>
            Configure the additional platform fee charged to customers when
            booking a venue through the ACTIV User App.
          </p>
        </div>
      </div>
      {!selected && error && (
        <p role="alert" className="notice error">
          {error}
        </p>
      )}
      <div className="glass-card fee-search">
        <label>
          Search venues{" "}
          <input
            className="input-control"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") void load();
            }}
            placeholder="Venue, reference, city or partner"
          />
        </label>
        <button
          className="btn btn-primary"
          type="button"
          onClick={() => void load()}
          disabled={loading}
        >
          {loading ? "Loading…" : "Search"}
        </button>
      </div>
      <div className="glass-card fee-list">
        <h2>Venue platform fees</h2>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Venue</th>
                <th>Public reference</th>
                <th>City</th>
                <th>Partner</th>
                <th>Effective fee</th>
                <th>Action</th>
              </tr>
            </thead>
            <tbody>
              {items.map((item) => (
                <tr key={item.id}>
                  <td>{item.name}</td>
                  <td>{item.publicReference ?? "—"}</td>
                  <td>{item.cityCode}</td>
                  <td>{item.partner?.legalName}</td>
                  <td>
                    {item.current
                      ? `${(item.current.rateBps / 100).toFixed(2)}% · ${item.current.scope}`
                      : "Inherited / unavailable"}
                  </td>
                  <td>
                    <button
                      className="btn"
                      type="button"
                      onClick={() => {
                        setStatus("");
                        void choose(item);
                      }}
                    >
                      Manage
                    </button>
                  </td>
                </tr>
              ))}
              {!items.length && (
                <tr>
                  <td colSpan={6}>
                    {loading ? "Loading venues…" : "No venues found."}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
      {selected && (
        <dialog
          ref={dialog}
          className="fee-dialog"
          aria-labelledby="fee-title"
          onCancel={(e) => {
            e.preventDefault();
            close();
          }}
          onClick={(e) => {
            if (e.target === e.currentTarget) close();
          }}
        >
          <div className="fee-content">
            <header>
              <div>
                <h2 id="fee-title">Manage platform fee</h2>
                <p>
                  {[
                    selected.name,
                    selected.publicReference,
                    selected.cityCode,
                    selected.partner?.legalName,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </p>
              </div>
              <button
                className="btn"
                aria-label="Close"
                disabled={saving}
                onClick={close}
              >
                ×
              </button>
            </header>
            {status && <p role="status">{status}</p>}
            {error && <p role="alert">{error}</p>}
            <p className="fee-preview">
              {loadingPolicy ? "Loading policy and revision history…"
                : preview?.customerPlatformFee
                  ? `Effective policy preview: ${(preview.customerPlatformFee.rateBps / 100).toFixed(2)}% · ${preview.customerPlatformFee.scope}`
                  : preview ? "No active venue or inherited policy" : "Policy preview unavailable"}
            </p>
            <form onSubmit={save}>
              <label>
                Customer platform fee (%){" "}
                <input
                  className="input-control"
                  type="number"
                  required
                  min="0"
                  max="100"
                  step="0.01"
                  value={rate}
                  onChange={(e) => setRate(e.target.value)}
                />
              </label>
              <label>
                Effective from{" "}
                <input
                  className="input-control"
                  type="datetime-local"
                  value={effectiveFrom}
                  onChange={(e) => setEffectiveFrom(e.target.value)}
                />
              </label>
              <label>
                Reason for change{" "}
                <input
                  className="input-control"
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  required
                />
              </label>
              <div className="fee-actions">
                <button
                  className="btn btn-primary"
                  type="submit"
                  disabled={saving}
                >
                  {saving ? "Publishing…" : "Save and publish"}
                </button>{" "}
                <button
                  className="btn"
                  type="button"
                  onClick={() => void reset()}
                  disabled={saving}
                >
                  Reset to inherited
                </button>
              </div>
            </form>
            <h3>Revision history</h3>
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Version</th>
                    <th>Rate</th>
                    <th>Effective</th>
                    <th>Reason</th>
                  </tr>
                </thead>
                <tbody>
                  {history.map((item) => (
                    <tr key={item.id}>
                      <td>{item.version}</td>
                      <td>{(item.rateBps / 100).toFixed(2)}%</td>
                      <td>{new Date(item.effectiveFrom).toLocaleString()}</td>
                      <td>{item.reason}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </dialog>
      )}
    </div>
  );
}
