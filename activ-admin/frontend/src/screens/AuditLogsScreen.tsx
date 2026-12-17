import { type FormEvent, useEffect, useState } from 'react';
import { AdminApi, type AuditLogItem } from '../apiClient';
import { formatIndiaDateTime } from '../utils/indiaDate';

const PAGE_LIMIT = 20;

const formatJson = (value: unknown) => {
  if (value === null || value === undefined) return '—';
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
};

const getActorLabel = (log: AuditLogItem) => {
  if (!log.actor) return log.actorId ? `User (${log.actorId.slice(0, 8)}…)` : 'System';
  return log.actor.name || log.actor.email || log.actor.phoneE164 || log.actor.id;
};

const formatAction = (action: string) => {
  const route = action.match(/^(GET|POST|PUT|PATCH|DELETE)\s+\/([^?]+)/i);
  if (!route) {
    const words = action.replace(/_/g, ' ').toLowerCase();
    return words.charAt(0).toUpperCase() + words.slice(1);
  }
  const method = route[1].toUpperCase();
  const path = route[2].toLowerCase().replace(/^api\/v\d+\//, '').replace(/\/$/, '');
  if (method === 'PATCH' && /^notifications\/[^/]+\/read$/.test(path)) return 'Notification marked as read';
  if (method === 'PATCH' && /^venues\/admin\/activities\/[^/]+\/approval$/.test(path)) return 'Activity approval updated';

  const verbs: Record<string, string> = { GET: 'View', POST: 'Submit', PATCH: 'Update', PUT: 'Update', DELETE: 'Delete' };
  const resource = path.split('/').filter(part => part && !part.startsWith(':') && part !== 'admin')
    .join(' / ').replace(/[-_]/g, ' ');
  return resource ? `${verbs[method]} ${resource}` : action;
};

const getActionColor = (action: string) => {
  const upper = action.toUpperCase();
  if (upper.includes('DELETE') || upper.includes('REVOKE') || upper.includes('CANCEL') || upper.includes('REJECT') || upper.includes('SUSPEND')) {
    return 'var(--danger)';
  }
  if (upper.includes('CREATE') || upper.includes('APPROVE') || upper.includes('PUBLISH') || upper.includes('VERIFY')) {
    return 'var(--success)';
  }
  if (upper.includes('UPDATE') || upper.includes('STATUS') || upper.includes('ROLE')) {
    return 'var(--warning)';
  }
  return 'var(--primary)';
};

export default function AuditLogsScreen() {
  const [logs, setLogs] = useState<AuditLogItem[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [searchInput, setSearchInput] = useState('');
  const [entityTypeInput, setEntityTypeInput] = useState('');
  const [fromInput, setFromInput] = useState('');
  const [toInput, setToInput] = useState('');

  const [filters, setFilters] = useState<{
    search?: string;
    entityType?: string;
    from?: string;
    to?: string;
  }>({});

  const [selectedLog, setSelectedLog] = useState<AuditLogItem | null>(null);

  useEffect(() => {
    loadLogs();
  }, [page, filters]);

  useEffect(() => {
    if (!selectedLog) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setSelectedLog(null);
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [selectedLog]);

  const loadLogs = async () => {
    try {
      setLoading(true);
      setError(null);
      const res = await AdminApi.getAuditLogs({
        ...filters,
        page,
        limit: PAGE_LIMIT,
      });
      setLogs(res.items || []);
      setTotal(res.total ?? 0);
    } catch (e: any) {
      setError(e?.message || 'Failed to load audit logs');
      setLogs([]);
      setTotal(0);
    } finally {
      setLoading(false);
    }
  };

  const handleApplyFilters = (event: FormEvent) => {
    event.preventDefault();
    setPage(1);
    setFilters({
      search: searchInput.trim() || undefined,
      entityType: entityTypeInput.trim() || undefined,
      from: fromInput || undefined,
      to: toInput || undefined,
    });
  };

  const handleResetFilters = () => {
    setSearchInput('');
    setEntityTypeInput('');
    setFromInput('');
    setToInput('');
    setPage(1);
    setFilters({});
  };

  const totalPages = Math.max(1, Math.ceil(total / PAGE_LIMIT));

  return (
    <div>
      <div className="page-header">
        <div>
          <h1 className="page-title">Audit Logs</h1>
          <p style={{ color: 'var(--text-muted)' }}>{total} total audit events</p>
        </div>
        <button className="btn" type="button" onClick={loadLogs} disabled={loading}>
          Refresh
        </button>
      </div>

      <form
        onSubmit={handleApplyFilters}
        className="glass-card"
        style={{
          padding: '16px',
          marginBottom: '20px',
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
          gap: '12px',
          alignItems: 'end',
        }}
      >
        <div>
          <label style={{ display: 'block', marginBottom: '6px', fontSize: '13px', color: 'var(--text-muted)' }}>
            Search
          </label>
          <input
            className="input-control"
            type="text"
            placeholder="Action, entity ID, actor..."
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
          />
        </div>
        <div>
          <label style={{ display: 'block', marginBottom: '6px', fontSize: '13px', color: 'var(--text-muted)' }}>
            Entity Type
          </label>
          <input
            className="input-control"
            type="text"
            placeholder="e.g. Booking, User, Venue"
            value={entityTypeInput}
            onChange={(e) => setEntityTypeInput(e.target.value)}
          />
        </div>
        <div>
          <label style={{ display: 'block', marginBottom: '6px', fontSize: '13px', color: 'var(--text-muted)' }}>
            From Date
          </label>
          <input
            className="input-control"
            type="date"
            value={fromInput}
            onChange={(e) => setFromInput(e.target.value)}
          />
        </div>
        <div>
          <label style={{ display: 'block', marginBottom: '6px', fontSize: '13px', color: 'var(--text-muted)' }}>
            To Date
          </label>
          <input
            className="input-control"
            type="date"
            value={toInput}
            onChange={(e) => setToInput(e.target.value)}
          />
        </div>
        <div style={{ display: 'flex', gap: '8px' }}>
          <button className="btn btn-primary" type="submit">
            Apply
          </button>
          <button className="btn" type="button" onClick={handleResetFilters}>
            Clear
          </button>
        </div>
      </form>

      <div className="glass-card table-wrapper">
        {loading ? (
          <div style={{ padding: '40px', textAlign: 'center' }}>Loading audit logs...</div>
        ) : error ? (
          <div style={{ padding: '40px', textAlign: 'center', color: 'var(--danger)' }}>
            {error}
          </div>
        ) : logs.length === 0 ? (
          <div style={{ padding: '40px', textAlign: 'center', color: 'var(--text-muted)' }}>
            No audit events found.
          </div>
        ) : (
          <table className="audit-table">
            <colgroup>
              <col style={{ width: '16%' }} />
              <col style={{ width: '19%' }} />
              <col style={{ width: '22%' }} />
              <col style={{ width: '14%' }} />
              <col />
              <col style={{ width: '112px' }} />
            </colgroup>
            <thead>
              <tr>
                <th>Timestamp</th>
                <th>Actor</th>
                <th>Action</th>
                <th>Entity</th>
                <th>Entity ID</th>
                <th>Changes</th>
              </tr>
            </thead>
            <tbody>
              {logs.map((log) => (
                <tr key={log.id}>
                  <td>{formatIndiaDateTime(log.createdAt)}</td>
                  <td>
                    <div style={{ fontWeight: 500 }}>{getActorLabel(log)}</div>
                    {log.actor?.email && (
                      <div style={{ fontSize: '12px', color: 'var(--text-muted)' }}>{log.actor.email}</div>
                    )}
                  </td>
                  <td>
                    <span className="audit-action" title={log.action} style={{ color: getActionColor(log.action) }}>
                      {formatAction(log.action)}
                    </span>
                  </td>
                  <td style={{ fontWeight: 500 }}>{log.entityType}</td>
                  <td style={{ fontFamily: 'monospace', fontSize: '12px' }}>{log.entityId}</td>
                  <td>
                    <button
                      className="btn"
                      type="button"
                      style={{ padding: '6px 10px', fontSize: '12px' }}
                      title="Compare the recorded before and after values"
                      onClick={() => setSelectedLog(log)}
                    >
                      View Diff
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: '20px' }}>
        <span style={{ color: 'var(--text-muted)', fontSize: '14px' }}>
          Page {page} of {totalPages}
        </span>
        <div style={{ display: 'flex', gap: '10px' }}>
          <button className="btn" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>
            Previous
          </button>
          <button className="btn" disabled={page >= totalPages} onClick={() => setPage((p) => p + 1)}>
            Next
          </button>
        </div>
      </div>

      {selectedLog && (
        <div
          onClick={() => setSelectedLog(null)}
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(0, 0, 0, 0.72)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '24px',
            zIndex: 1000,
          }}
        >
          <div
            className="glass-card"
            onClick={(e) => e.stopPropagation()}
            style={{
              width: '100%',
              maxWidth: '860px',
              maxHeight: '85vh',
              overflowY: 'auto',
              padding: '24px',
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px' }}>
              <div>
                <h2 style={{ fontSize: '20px', marginBottom: '4px' }}>Audit Event Details</h2>
                <p style={{ color: 'var(--text-muted)', fontSize: '13px' }}>
                  {selectedLog.action} • {selectedLog.entityType} ({selectedLog.entityId})
                </p>
              </div>
              <button className="btn" type="button" onClick={() => setSelectedLog(null)}>
                Close
              </button>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '12px', marginBottom: '20px' }}>
              <div>
                <div style={{ fontSize: '12px', color: 'var(--text-muted)' }}>Timestamp</div>
                <div>{formatIndiaDateTime(selectedLog.createdAt)}</div>
              </div>
              <div>
                <div style={{ fontSize: '12px', color: 'var(--text-muted)' }}>Actor</div>
                <div>{getActorLabel(selectedLog)}</div>
              </div>
              <div>
                <div style={{ fontSize: '12px', color: 'var(--text-muted)' }}>Actor Type</div>
                <div>{selectedLog.actor ? (selectedLog.actor.isAdmin ? 'Admin' : 'User') : 'System'}</div>
              </div>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))', gap: '16px' }}>
              <div>
                <div style={{ fontSize: '13px', fontWeight: 600, marginBottom: '8px' }}>Before</div>
                <pre
                  style={{
                    background: 'rgba(0, 0, 0, 0.35)',
                    padding: '12px',
                    borderRadius: '8px',
                    fontSize: '12px',
                    overflowX: 'auto',
                    margin: 0,
                  }}
                >
                  {formatJson(selectedLog.beforeJson)}
                </pre>
              </div>
              <div>
                <div style={{ fontSize: '13px', fontWeight: 600, marginBottom: '8px' }}>After</div>
                <pre
                  style={{
                    background: 'rgba(0, 0, 0, 0.35)',
                    padding: '12px',
                    borderRadius: '8px',
                    fontSize: '12px',
                    overflowX: 'auto',
                    margin: 0,
                  }}
                >
                  {formatJson(selectedLog.afterJson)}
                </pre>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
