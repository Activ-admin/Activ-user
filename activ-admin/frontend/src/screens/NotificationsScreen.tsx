import { type FormEvent, useEffect, useState } from 'react';
import { AdminApi, type NotificationItem, type NotificationStats } from '../apiClient';
import { formatIndiaDateTime } from '../utils/indiaDate';

const PAGE_LIMIT = 15;

const getStatusColor = (status: string) => {
  switch (status) {
    case 'SENT':
      return 'var(--success)';
    case 'FAILED':
      return 'var(--danger)';
    case 'PENDING':
      return 'var(--warning)';
    default:
      return 'var(--primary)';
  }
};

const getRecipientLabel = (item: NotificationItem) => {
  if (!item.user) return item.userId;
  return item.user.name || item.user.email || item.user.phoneE164 || item.user.id;
};

export default function NotificationsScreen() {
  const [stats, setStats] = useState<NotificationStats | null>(null);
  const [items, setItems] = useState<NotificationItem[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Filters
  const [searchInput, setSearchInput] = useState('');
  const [statusInput, setStatusInput] = useState('');
  const [filters, setFilters] = useState<{ search?: string; status?: string }>({});

  // Broadcast modal & form
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [targetMode, setTargetMode] = useState<'all' | 'specific'>('all');
  const [userIdsText, setUserIdsText] = useState('');
  const [sending, setSending] = useState(false);
  const [modalError, setModalError] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  useEffect(() => {
    loadStats();
  }, []);

  useEffect(() => {
    loadNotifications();
  }, [page, filters]);

  useEffect(() => {
    if (!isModalOpen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !sending) {
        setIsModalOpen(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isModalOpen, sending]);

  const loadStats = async () => {
    try {
      const res = await AdminApi.getNotificationStats();
      setStats(res);
    } catch {
      // Non-fatal if stats fail while list loads
    }
  };

  const loadNotifications = async () => {
    try {
      setLoading(true);
      setError(null);
      const res = await AdminApi.getNotifications({
        ...filters,
        page,
        limit: PAGE_LIMIT,
      });
      setItems(res.items || []);
      setTotal(res.total ?? 0);
    } catch (e: any) {
      setError(e?.message || 'Failed to load notifications');
      setItems([]);
      setTotal(0);
    } finally {
      setLoading(false);
    }
  };

  const handleRefresh = () => {
    loadStats();
    loadNotifications();
  };

  const handleApplyFilters = (e: FormEvent) => {
    e.preventDefault();
    setPage(1);
    setFilters({
      search: searchInput.trim() || undefined,
      status: statusInput || undefined,
    });
  };

  const handleClearFilters = () => {
    setSearchInput('');
    setStatusInput('');
    setPage(1);
    setFilters({});
  };

  const openNewNotificationModal = () => {
    setModalError(null);
    setIsModalOpen(true);
  };

  const closeNewNotificationModal = () => {
    if (sending) return;
    setIsModalOpen(false);
  };

  const handleSendBroadcast = async (e: FormEvent) => {
    e.preventDefault();
    setModalError(null);

    const trimmedTitle = title.trim();
    const trimmedBody = body.trim();
    if (!trimmedTitle || !trimmedBody) {
      setModalError('Title and message body are required.');
      return;
    }

    const parsedUserIds = userIdsText
      .split(/[\s,]+/)
      .map((s) => s.trim())
      .filter(Boolean);

    if (targetMode === 'specific' && parsedUserIds.length === 0) {
      setModalError('Enter at least one user ID or switch target to All Active Users.');
      return;
    }

    try {
      setSending(true);
      const res = await AdminApi.broadcastNotification({
        title: trimmedTitle,
        body: trimmedBody,
        ...(targetMode === 'all' ? { all: true } : { userIds: parsedUserIds }),
      });

      const created = res.created ?? res.scheduled ?? 0;
      const pushed = res.pushed ?? 0;
      setSuccessMessage(`Broadcast queued: ${created} notification(s) created, ${pushed} push(es) dispatched.`);
      setTitle('');
      setBody('');
      if (targetMode === 'specific') setUserIdsText('');
      setIsModalOpen(false);
      handleRefresh();
    } catch (e: any) {
      setModalError(e?.message || 'Failed to send broadcast');
    } finally {
      setSending(false);
    }
  };

  const totalPages = Math.max(1, Math.ceil(total / PAGE_LIMIT));

  return (
    <div>
      <div className="page-header">
        <div>
          <h1 className="page-title">Notifications</h1>
          <p style={{ color: 'var(--text-muted)' }}>Broadcast alerts and inspect delivery history</p>
        </div>
        <div style={{ display: 'flex', gap: '10px' }}>
          <button className="btn" type="button" onClick={handleRefresh} disabled={loading}>
            Refresh
          </button>
          <button className="btn btn-primary" type="button" onClick={openNewNotificationModal}>
            Send Broadcast
          </button>
        </div>
      </div>

      {successMessage && (
        <div
          className="glass-card"
          style={{
            padding: '12px 16px',
            marginBottom: '16px',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            color: 'var(--success)',
            borderColor: 'var(--success)',
          }}
        >
          <span>{successMessage}</span>
          <button
            className="btn"
            type="button"
            style={{ padding: '4px 10px', fontSize: '12px' }}
            onClick={() => setSuccessMessage(null)}
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Stats */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))',
          gap: '14px',
          marginBottom: '20px',
        }}
      >
        <div className="glass-card" style={{ padding: '16px' }}>
          <div style={{ fontSize: '12px', color: 'var(--text-muted)' }}>Registered Devices</div>
          <div style={{ fontSize: '22px', fontWeight: 700, marginTop: '4px' }}>{stats?.devices ?? '—'}</div>
        </div>
        <div className="glass-card" style={{ padding: '16px' }}>
          <div style={{ fontSize: '12px', color: 'var(--text-muted)' }}>Total Notifications</div>
          <div style={{ fontSize: '22px', fontWeight: 700, marginTop: '4px' }}>{stats?.total ?? '—'}</div>
        </div>
        <div className="glass-card" style={{ padding: '16px' }}>
          <div style={{ fontSize: '12px', color: 'var(--text-muted)' }}>Sent</div>
          <div style={{ fontSize: '22px', fontWeight: 700, marginTop: '4px', color: 'var(--success)' }}>
            {stats?.sent ?? '—'}
          </div>
        </div>
        <div className="glass-card" style={{ padding: '16px' }}>
          <div style={{ fontSize: '12px', color: 'var(--text-muted)' }}>Pending</div>
          <div style={{ fontSize: '22px', fontWeight: 700, marginTop: '4px', color: 'var(--warning)' }}>
            {stats?.pending ?? '—'}
          </div>
        </div>
        <div className="glass-card" style={{ padding: '16px' }}>
          <div style={{ fontSize: '12px', color: 'var(--text-muted)' }}>Failed</div>
          <div style={{ fontSize: '22px', fontWeight: 700, marginTop: '4px', color: 'var(--danger)' }}>
            {stats?.failed ?? '—'}
          </div>
        </div>
        <div className="glass-card" style={{ padding: '16px' }}>
          <div style={{ fontSize: '12px', color: 'var(--text-muted)' }}>Unread</div>
          <div style={{ fontSize: '22px', fontWeight: 700, marginTop: '4px' }}>{stats?.unread ?? '—'}</div>
        </div>
      </div>

      {/* Filters */}
      <form
        onSubmit={handleApplyFilters}
        className="glass-card"
        style={{
          padding: '16px',
          marginBottom: '20px',
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))',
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
            placeholder="Title, message, user..."
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
          />
        </div>
        <div>
          <label style={{ display: 'block', marginBottom: '6px', fontSize: '13px', color: 'var(--text-muted)' }}>
            Status
          </label>
          <select
            className="input-control"
            value={statusInput}
            onChange={(e) => setStatusInput(e.target.value)}
          >
            <option value="">All Statuses</option>
            <option value="PENDING">PENDING</option>
            <option value="SENT">SENT</option>
            <option value="FAILED">FAILED</option>
          </select>
        </div>
        <div style={{ display: 'flex', gap: '8px' }}>
          <button className="btn btn-primary" type="submit">
            Apply
          </button>
          <button className="btn" type="button" onClick={handleClearFilters}>
            Clear
          </button>
        </div>
      </form>

      {/* History Table */}
      <div className="glass-card table-wrapper">
        {loading ? (
          <div style={{ padding: '40px', textAlign: 'center' }}>Loading notifications...</div>
        ) : error ? (
          <div style={{ padding: '40px', textAlign: 'center', color: 'var(--danger)' }}>{error}</div>
        ) : items.length === 0 ? (
          <div style={{ padding: '40px', textAlign: 'center', color: 'var(--text-muted)' }}>
            No notifications found.
          </div>
        ) : (
          <table>
            <thead>
              <tr>
                <th>Date</th>
                <th>Recipient</th>
                <th>Type</th>
                <th>Title & Message</th>
                <th>Status</th>
                <th>Read</th>
              </tr>
            </thead>
            <tbody>
              {items.map((item) => (
                <tr key={item.id}>
                  <td style={{ whiteSpace: 'nowrap' }}>{formatIndiaDateTime(item.createdAt)}</td>
                  <td>
                    <div style={{ fontWeight: 500 }}>{getRecipientLabel(item)}</div>
                    {item.user?.email && (
                      <div style={{ fontSize: '12px', color: 'var(--text-muted)' }}>{item.user.email}</div>
                    )}
                  </td>
                  <td>{item.type}</td>
                  <td style={{ maxWidth: '340px' }}>
                    <div style={{ fontWeight: 600 }}>{item.title}</div>
                    <div style={{ fontSize: '13px', color: 'var(--text-muted)' }}>{item.body}</div>
                  </td>
                  <td>
                    <span className="badge" style={{ background: getStatusColor(item.status), color: '#fff' }}>
                      {item.status}
                    </span>
                  </td>
                  <td style={{ whiteSpace: 'nowrap', fontSize: '13px', color: 'var(--text-muted)' }}>
                    {item.readAt ? formatIndiaDateTime(item.readAt) : 'Unread'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: '20px' }}>
        <span style={{ color: 'var(--text-muted)', fontSize: '14px' }}>
          Page {page} of {totalPages} ({total} total)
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

      {isModalOpen && (
        <div
          onClick={closeNewNotificationModal}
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
              maxWidth: '640px',
              padding: '24px',
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '18px' }}>
              <div>
                <h2 style={{ fontSize: '20px', marginBottom: '4px' }}>Send Broadcast</h2>
                <p style={{ color: 'var(--text-muted)', fontSize: '13px' }}>
                  Send a broadcast notification to active users
                </p>
              </div>
              <button className="btn" type="button" onClick={closeNewNotificationModal} disabled={sending}>
                Close
              </button>
            </div>

            <form onSubmit={handleSendBroadcast}>
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
                  gap: '12px',
                  marginBottom: '12px',
                }}
              >
                <div>
                  <label style={{ display: 'block', marginBottom: '6px', fontSize: '13px', color: 'var(--text-muted)' }}>
                    Title
                  </label>
                  <input
                    className="input-control"
                    type="text"
                    placeholder="Notification title"
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                    autoFocus
                  />
                </div>
                <div>
                  <label style={{ display: 'block', marginBottom: '6px', fontSize: '13px', color: 'var(--text-muted)' }}>
                    Target Audience
                  </label>
                  <select
                    className="input-control"
                    value={targetMode}
                    onChange={(e) => setTargetMode(e.target.value as 'all' | 'specific')}
                  >
                    <option value="all">All Active Users</option>
                    <option value="specific">Specific User IDs</option>
                  </select>
                </div>
              </div>

              {targetMode === 'specific' && (
                <div style={{ marginBottom: '12px' }}>
                  <label style={{ display: 'block', marginBottom: '6px', fontSize: '13px', color: 'var(--text-muted)' }}>
                    User IDs (comma or newline separated UUIDs)
                  </label>
                  <input
                    className="input-control"
                    type="text"
                    placeholder="uuid-1, uuid-2"
                    value={userIdsText}
                    onChange={(e) => setUserIdsText(e.target.value)}
                  />
                </div>
              )}

              <div style={{ marginBottom: '16px' }}>
                <label style={{ display: 'block', marginBottom: '6px', fontSize: '13px', color: 'var(--text-muted)' }}>
                  Message
                </label>
                <textarea
                  className="input-control"
                  rows={4}
                  placeholder="Write the notification message..."
                  value={body}
                  onChange={(e) => setBody(e.target.value)}
                  style={{ resize: 'vertical' }}
                />
              </div>

              {modalError && (
                <div style={{ marginBottom: '14px', fontSize: '13px', color: 'var(--danger)' }}>
                  {modalError}
                </div>
              )}

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px' }}>
                <button className="btn" type="button" onClick={closeNewNotificationModal} disabled={sending}>
                  Cancel
                </button>
                <button className="btn btn-primary" type="submit" disabled={sending}>
                  {sending ? 'Sending...' : 'Send Broadcast'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
