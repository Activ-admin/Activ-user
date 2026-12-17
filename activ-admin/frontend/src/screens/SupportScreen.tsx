import { useEffect, useRef, useState } from 'react';
import { AdminApi, type SupportTicket, type TicketStatus } from '../apiClient';
import { formatIndiaDate, formatIndiaDateTime } from '../utils/indiaDate';

const statuses = {
  OPEN: ['Open', 'var(--primary)'],
  IN_PROGRESS: ['In Progress', 'var(--warning)'],
  RESOLVED: ['Resolved', 'var(--success)'],
  CLOSED: ['Closed', 'var(--text-muted)'],
} satisfies Record<TicketStatus, string[]>;

function StatusBadge({ status }: { status: TicketStatus }) {
  const [label, color] = statuses[status];
  return <span className="badge" style={{ background: color, color: '#050603', whiteSpace: 'nowrap' }}>{label}</span>;
}

function TicketDialog({ id, close, saved }: {
  id: string;
  close: () => void;
  saved: (ticket: SupportTicket) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [ticket, setTicket] = useState<SupportTicket>();
  const [status, setStatus] = useState<TicketStatus>('OPEN');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => node.close();
  }, []);

  useEffect(() => {
    let active = true;
    setError('');
    AdminApi.getSupportTicket(id).then(data => {
      if (!active) return;
      setTicket(data);
      setStatus(data.status);
    }).catch(() => {
      if (active) setError('Could not load this ticket.');
    });
    return () => { active = false; };
  }, [id, retry]);

  async function save() {
    if (!ticket || saving || status === ticket.status) return;
    setSaving(true);
    setError('');
    try {
      const result = await AdminApi.updateTicketStatus(id, status);
      saved({ ...ticket, status: result.status });
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not update this ticket.');
      setSaving(false);
    }
  }

  return (
    <dialog ref={dialog} className="user-detail-modal glass-card ticket-dialog" aria-label="Support ticket details"
      onCancel={event => { event.preventDefault(); if (!saving) close(); }}
      onClick={event => {
        if (saving || event.target !== event.currentTarget) return;
        const box = event.currentTarget.getBoundingClientRect();
        if (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom) close();
      }}>
      <button className="user-modal-close" disabled={saving} onClick={close} aria-label="Close ticket details">×</button>
      {ticket ? (
        <>
          <header className="booking-detail-header">
            <div><h2>{ticket.subject}</h2><p>Created {formatIndiaDateTime(ticket.createdAt)}</p></div>
            <StatusBadge status={ticket.status} />
          </header>
          <section className="user-detail-section">
            <h3>Customer message</h3>
            <p style={{ whiteSpace: 'pre-wrap', lineHeight: 1.6 }}>{ticket.message}</p>
          </section>
          <section className="user-detail-section">
            <h3>Customer and booking</h3>
            <div className="detail-grid">
              {[
                ['Customer', ticket.user.name], ['Phone', ticket.user.phoneE164],
                ['Email', ticket.user.email], ['Booking code', ticket.booking?.publicCode ?? 'No linked booking'],
                ['Booking status', ticket.booking?.status?.replace(/_/g, ' ')],
                ['Last updated', formatIndiaDateTime(ticket.updatedAt)], ['Ticket ID', ticket.id], ['User ID', ticket.user.id],
              ].map(([name, value]) => (
                <div className="detail-field" key={name}><span>{name}</span><strong>{value || '—'}</strong></div>
              ))}
            </div>
          </section>
          <section className="user-detail-section">
            <h3>Update ticket status</h3>
            <div className="ticket-actions">
              <select className="input-control" aria-label="Ticket status" disabled={saving} value={status}
                onChange={event => { setStatus(event.target.value as TicketStatus); setError(''); }}>
                {Object.entries(statuses).map(([key, [name]]) => <option key={key} value={key}>{name}</option>)}
              </select>
              <button className="btn" disabled={saving} onClick={close}>Cancel</button>
              <button className="btn btn-primary" disabled={saving || status === ticket.status} onClick={save}>
                {saving ? 'Saving…' : 'Save changes'}
              </button>
            </div>
          </section>
        </>
      ) : !error && <p role="status">Loading ticket…</p>}
      {error && <p role="alert">{error} {!ticket && <button className="btn" onClick={() => setRetry(n => n + 1)}>Retry</button>}</p>}
    </dialog>
  );
}

export default function SupportScreen() {
  const [tickets, setTickets] = useState<SupportTicket[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [notice, setNotice] = useState('');

  useEffect(() => {
    let active = true;
    setLoading(true);
    setFailed(false);
    setNotice('');
    AdminApi.getSupportTickets({ page, limit: 15 }).then(res => {
      if (!active) return;
      setTickets(res.items);
      setTotal(res.total);
    }).catch(() => { if (active) setFailed(true); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [page, refresh]);

  return (
    <div>
      <div className="page-header">
        <div>
          <h1 className="page-title">Support Tickets</h1>
          <p style={{ color: 'var(--text-muted)' }}>{total} tickets</p>
        </div>
        <button className="btn" disabled={loading} onClick={() => setRefresh(n => n + 1)}>Refresh</button>
      </div>
      {notice && <p role="status" style={{ color: 'var(--primary)', marginBottom: 12 }}>{notice}</p>}
      <div className="glass-card table-wrapper">
        {loading || failed || !tickets.length ? (
          <div style={{ padding: 40, textAlign: 'center' }}>
            {loading ? 'Loading…' : failed ? 'Could not load tickets. Refresh to try again.' : 'No support tickets.'}
          </div>
        ) : (
          <table>
            <thead><tr><th>Subject</th><th>User</th><th>Booking Code</th><th>Status</th><th>Date</th></tr></thead>
            <tbody>
              {tickets.map(t => (
                <tr key={t.id} className="clickable-row" onClick={() => { setNotice(''); setSelected(t.id); }}>
                  <td><button className="ticket-subject" aria-haspopup="dialog">{t.subject}</button></td>
                  <td>{t.user.name || t.user.phoneE164 || t.user.email || '—'}</td>
                  <td>{t.booking?.publicCode || '—'}</td>
                  <td><StatusBadge status={t.status} /></td>
                  <td>{formatIndiaDate(t.createdAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 20, gap: 10 }}>
        <button className="btn" disabled={loading || page === 1} onClick={() => setPage(p => p - 1)}>Previous</button>
        <button className="btn" disabled={loading || failed || page * 15 >= total} onClick={() => setPage(p => p + 1)}>Next</button>
      </div>
      {selected && <TicketDialog key={selected} id={selected} close={() => setSelected(null)} saved={ticket => {
        setTickets(rows => rows.map(row => row.id === ticket.id ? ticket : row));
        setNotice('Ticket updated to ' + statuses[ticket.status][0] + '.');
        setSelected(null);
      }} />}
    </div>
  );
}
