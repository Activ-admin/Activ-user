import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { AdminApi } from '../apiClient';

const unwrap = (response: any) => response?.data?.data ?? response?.data ?? response;

export default function PlatformFeesScreen() {
  const [items, setItems] = useState<any[]>([]);
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<any | null>(null);
  const [rate, setRate] = useState('');
  const [effectiveFrom, setEffectiveFrom] = useState('');
  const [reason, setReason] = useState('');
  const [history, setHistory] = useState<any[]>([]);
  const [preview, setPreview] = useState<any | null>(null);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);

  const load = async () => {
    setLoading(true);
    try {
      const result = unwrap(await AdminApi.getPlatformFees({ search: search || undefined }));
      setItems(result?.items ?? []);
      setError('');
    } catch (err: any) { setError(err?.message || 'Could not load platform fees'); }
    finally { setLoading(false); }
  };

  useEffect(() => { void load(); }, []);

  const choose = async (venue: any) => {
    setSelected(venue);
    setRate(venue.current ? String((venue.current.rateBps / 100).toFixed(2)) : '0');
    try {
      const [historyResult, previewResult] = await Promise.all([AdminApi.getPlatformFeeHistory(venue.id), AdminApi.getPlatformFeePreview(venue.id)]);
      setHistory(unwrap(historyResult) ?? []);
      setPreview(unwrap(previewResult));
    }
    catch (err: any) { setError(err?.message || 'Could not load revision history'); }
  };

  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (!selected) return;
    const rateBps = Math.round(Number(rate) * 100);
    if (!Number.isInteger(rateBps) || rateBps < 0 || rateBps > 10000) return setError('Enter a percentage from 0 to 100');
    if (!reason.trim()) return setError('Reason is required');
    setSaving(true);
    try {
      await AdminApi.publishPlatformFee(selected.id, { rateBps, effectiveFrom: effectiveFrom ? new Date(effectiveFrom).toISOString() : undefined, reason: reason.trim() });
      setStatus('Platform fee published'); setReason(''); await load(); await choose({ ...selected, current: { rateBps } });
    } catch (err: any) { setError(err?.message || 'Could not publish platform fee'); }
    finally { setSaving(false); }
  };

  const reset = async () => {
    if (!selected || !reason.trim()) return setError('Reason is required');
    try { await AdminApi.resetPlatformFee(selected.id, { mode: 'current', reason: reason.trim() }); setStatus('Venue override reset to inherited policy'); setReason(''); await load(); await choose(selected); }
    catch (err: any) { setError(err?.message || 'Could not reset platform fee'); }
  };

  return <div className="page-shell">
    <div className="page-header"><div><h1>User Platform Fee</h1><p>Configure the additional platform fee charged to customers when booking a venue through the ACTIV User App.</p></div></div>
    {status && <p role="status" className="notice success">{status}</p>}
    {error && <p role="alert" className="notice error">{error}</p>}
    <div className="glass-card" style={{ marginBottom: 16 }}>
      <label>Search venues <input className="input-control" value={search} onChange={e => setSearch(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') void load(); }} placeholder="Venue, reference, city or partner" /></label>
      <button className="btn btn-primary" type="button" onClick={() => void load()} disabled={loading}>{loading ? 'Loading…' : 'Search'}</button>
    </div>
    <div className="glass-card">
      <h2>Venue platform fees</h2>
      <div className="table-wrap"><table><thead><tr><th>Venue</th><th>Public reference</th><th>City</th><th>Partner</th><th>Effective fee</th><th /></tr></thead><tbody>
        {items.map(item => <tr key={item.id}><td>{item.name}</td><td>{item.publicReference ?? '—'}</td><td>{item.cityCode}</td><td>{item.partner?.legalName}</td><td>{item.current ? `${(item.current.rateBps / 100).toFixed(2)}% · ${item.current.scope}` : 'Inherited / unavailable'}</td><td><button className="btn" type="button" onClick={() => void choose(item)}>Manage</button></td></tr>)}
        {!items.length && <tr><td colSpan={6}>{loading ? 'Loading venues…' : 'No venues found.'}</td></tr>}
      </tbody></table></div>
    </div>
    {selected && <div className="glass-card" style={{ marginTop: 16 }}>
      <h2>{selected.name}</h2><p>{selected.cityCode} · {selected.partner?.legalName}</p>
      <p>Effective policy preview: {preview?.customerPlatformFee ? `${(preview.customerPlatformFee.rateBps / 100).toFixed(2)}% · ${preview.customerPlatformFee.scope}` : 'No active venue or inherited policy'}</p>
      <form onSubmit={save}>
        <label>Customer platform fee (%) <input className="input-control" type="number" min="0" max="100" step="0.01" value={rate} onChange={e => setRate(e.target.value)} /></label>
        <label>Effective from <input className="input-control" type="datetime-local" value={effectiveFrom} onChange={e => setEffectiveFrom(e.target.value)} /></label>
        <label>Reason for change <input className="input-control" value={reason} onChange={e => setReason(e.target.value)} required /></label>
        <button className="btn btn-primary" type="submit" disabled={saving}>{saving ? 'Publishing…' : 'Save and publish'}</button> <button className="btn" type="button" onClick={() => void reset()} disabled={saving}>Reset to inherited</button>
      </form>
      <h3>Revision history</h3><div className="table-wrap"><table><thead><tr><th>Version</th><th>Rate</th><th>Effective</th><th>Reason</th></tr></thead><tbody>{history.map(item => <tr key={item.id}><td>{item.version}</td><td>{(item.rateBps / 100).toFixed(2)}%</td><td>{new Date(item.effectiveFrom).toLocaleString()}</td><td>{item.reason}</td></tr>)}</tbody></table></div>
    </div>}
  </div>;
}
