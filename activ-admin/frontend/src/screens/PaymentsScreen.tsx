import { useEffect, useRef, useState } from 'react';
import { AdminApi } from '../apiClient';
import { platformFeeGstPaise } from '../utils/platformFeeGst';
import { formatIndiaDate, formatIndiaDateTime as dateTime } from '../utils/indiaDate';

const money = (p: { amountPaise: string | number; currency?: string }) =>
  (Number(p.amountPaise) / 100).toLocaleString('en-IN', { style: 'currency', currency: p.currency || 'INR' });
const label = (value?: string) => value?.replace(/_/g, ' ').toLowerCase().replace(/\b\w/g, c => c.toUpperCase());

export default function PaymentsScreen() {
  const [payments, setPayments] = useState<any[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState<string | null>(null);

  useEffect(() => {
    loadPayments();
  }, [page]);

  const loadPayments = async () => {
    try {
      setLoading(true);
      const res = await AdminApi.getPayments({ page, limit: 15 });
      setPayments(res.items);
      setTotal(res.total);
    } catch (e) {
      console.error(e);
    } finally {
      setLoading(false);
    }
  };

  const getStatusColor = (status: string) => {
    switch(status) {
      case 'CAPTURED': return 'var(--success)';
      case 'CREATED': return 'var(--warning)';
      case 'FAILED': return 'var(--danger)';
      case 'REFUNDED': return 'var(--text-muted)';
      default: return 'var(--primary)';
    }
  };

  return (
    <div>
      <div className="page-header">
        <div>
          <h1 className="page-title">Payments</h1>
          <p style={{ color: 'var(--text-muted)' }}>{total} total payments</p>
        </div>
        <button
          className="btn btn-primary"
          disabled={loading || payments.length === 0}
          onClick={() => {
            const rows = [
              ['Booking Code', 'Provider ID', 'Amount (INR)', 'Status', 'Date'],
              ...payments.map(p => [
                p.booking.publicCode,
                p.providerPaymentId || '',
                (parseInt(p.amountPaise) / 100).toFixed(2),
                p.status,
                formatIndiaDate(p.createdAt),
              ]),
            ];
            const csv = rows.map(r => r.map(v => `"${String(v).replace(/"/g, '""')}"`).join(',')).join('\n');
            const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = `payments-page-${page}.csv`;
            a.click();
            URL.revokeObjectURL(url);
          }}
        >
          Export CSV
        </button>
      </div>

      <div className="glass-card table-wrapper">
        {loading ? (
          <div style={{ padding: '40px', textAlign: 'center' }}>Loading...</div>
        ) : (
          <table>
            <thead>
              <tr>
                <th>Booking Code</th>
                <th>Provider ID</th>
                <th>Amount</th>
                <th>Status</th>
                <th>Date</th>
              </tr>
            </thead>
            <tbody>
              {payments.map(p => (
                <tr key={p.id} className="clickable-row" tabIndex={0}
                  aria-haspopup="dialog" aria-label={`Payment details for ${p.booking.publicCode}`}
                  onClick={() => setSelected(p.id)}
                  onKeyDown={event => {
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault();
                      setSelected(p.id);
                    }
                  }}>
                  <td style={{ fontWeight: 500 }}>{p.booking.publicCode}</td>
                  <td>{p.providerPaymentId || '—'}</td>
                  <td style={{ fontWeight: 600 }}>₹{(parseInt(p.amountPaise) / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</td>
                  <td>
                    <span className="badge" style={{ background: getStatusColor(p.status), color: '#050603' }}>
                      {label(p.status)}
                    </span>
                  </td>
                  <td>{formatIndiaDate(p.createdAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      
      <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: '20px', gap: '10px' }}>
        <button className="btn" disabled={page === 1} onClick={() => setPage(p => p - 1)}>Previous</button>
        <button className="btn" disabled={payments.length < 15} onClick={() => setPage(p => p + 1)}>Next</button>
      </div>
      {selected && <PaymentDialog key={selected} id={selected} close={() => setSelected(null)} />}
    </div>
  );
}

function PaymentDialog({ id, close }: { id: string; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [payment, setPayment] = useState<any>(null);
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => node.close();
  }, []);

  useEffect(() => {
    let active = true;
    setFailed(false);
    AdminApi.getPaymentDetails(id).then(data => {
      if (active) setPayment(data);
    }).catch(() => {
      if (active) setFailed(true);
    });
    return () => { active = false; };
  }, [id, retry]);

  return (
    <dialog ref={dialog} aria-label="Payment details" onCancel={close}
      style={{ background: 'transparent', border: 0, color: 'inherit', margin: 0, padding: 0, width: '100%', height: '100%', maxWidth: 'none', maxHeight: 'none' }}>
      <div className="user-modal-backdrop" style={{ position: 'absolute' }} onMouseDown={event => { if (event.target === event.currentTarget) close(); }}>
        <div className="user-detail-modal booking-detail-modal glass-card">
          <button className="user-modal-close" type="button" onClick={close} aria-label="Close payment details">×</button>
          {failed ? <div role="alert">Couldn’t load payment details. <button className="btn" onClick={() => setRetry(n => n + 1)}>Retry</button></div>
            : payment ? <PaymentDetails payment={payment} /> : <p role="status">Loading payment details…</p>}
        </div>
      </div>
    </dialog>
  );
}

function Fields({ title, rows }: { title: string; rows: [string, string | null | undefined][] }) {
  return (
    <section className="user-detail-section">
      <h3>{title}</h3>
      <div className="detail-grid">
        {rows.map(([name, value]) => (
          <div className="detail-field" key={name}><span>{name}</span><strong>{value || '—'}</strong></div>
        ))}
      </div>
    </section>
  );
}

function PaymentDetails({ payment: p }: { payment: any }) {
  const b = p.booking;
  const facility = b.slot.facility;
  const method = p.method === 'upi' ? 'UPI' : p.method === 'emi' ? 'EMI'
    : p.method === 'netbanking' ? 'Net banking' : label(p.method) || 'Unavailable';
  const snapshot = b.financialSnapshot || {};
  const financial = snapshot.financial || {};
  const gst = platformFeeGstPaise(snapshot);
  const fee = financial.customerPlatformFee?.amountPaise;
  const subtotal = financial.slotAmountPaise ?? snapshot.subtotal;
  const amount = (amountPaise: number) => money({ amountPaise, currency: p.currency });
  return (
    <>
      <header className="booking-detail-header">
        <div><h2>Payment · {b.publicCode}</h2><p>Created {dateTime(p.createdAt)}</p></div>
      </header>
      <div className="user-summary-grid booking-summary">
        {[['Amount', money(p)], ['Payment status', label(p.status)], ['Payment method', method], ['Gateway', label(p.provider)]].map(([name, value]) => (
          <div className="user-summary-card" key={name}><span>{value}</span><p>{name}</p></div>
        ))}
      </div>
      <Fields title="Customer and venue" rows={[
        ['Booking customer', b.user.name], ['Venue', facility.venue.name],
        ['Customer phone', b.user.phoneE164], ['Venue partner', facility.venue.partnerProfile?.displayName],
        ['Customer email', b.user.email], ['Activity / facility', [facility.activity?.name, facility.name].filter(Boolean).join(' · ')],
        ['Booking status', label(b.status)], ['Session starts', dateTime(b.startsAt)],
      ]} />
      <Fields title="Financial breakdown" rows={[
        ...(subtotal != null ? [['Booking amount', amount(subtotal)] as [string, string]] : []),
        ...(snapshot.discount > 0 ? [['Discount', amount(-snapshot.discount)] as [string, string]] : []),
        ['User Platform Fee (excl. GST)', fee == null ? 'Not recorded' : amount(fee)],
        ['GST on User Platform Fee', gst == null ? 'Not recorded' : amount(gst)],
        ['Total customer payment', money(p)],
      ]} />
      {p.allocations.length === 0 && <section className="user-detail-section"><h3>Partner payout</h3><p>No payout allocation recorded for this booking.</p></section>}
      {p.allocations.map((a: any) => <Fields key={a.id} title="Partner payout for this booking" rows={[
        ['Payout recipient', a.recipient || 'Unavailable'], ['Batch status', label(a.status)],
        ['Allocated amount', money(a)], ['Batch ID', a.batchId],
        ...(a.recoveredAt ? [['Recovered at', dateTime(a.recoveredAt)] as [string, string]] : []),
      ]} />)}
      <Fields title="Transaction and gateway settlement" rows={[
        ['Payment ID', p.id], ['Booking ID', b.id], ['Gateway payment ID', p.providerPaymentId],
        ['Gateway order ID', p.providerOrderId], ['Order status', label(p.orderStatus)], ['Captured', dateTime(p.capturedAt)],
        ['Settlement ID', p.gatewaySettlementId], ['Settlement UTR', p.gatewaySettlementUtr],
        ['Gateway settled', dateTime(p.gatewaySettledAt)], ['Last updated', dateTime(p.updatedAt)],
      ]} />
      {p.refunds.length === 0 && <section className="user-detail-section"><h3>Refunds</h3><p>No refunds recorded.</p></section>}
      {p.refunds.map((r: any) => <Fields key={r.id} title="Refund" rows={[
        ['Amount', money({ ...r, currency: p.currency })], ['Status', label(r.status)],
        ['Refund ID', r.id], ['Gateway reference', r.providerRef],
        ['Requested', dateTime(r.createdAt)], ['Updated', dateTime(r.updatedAt)],
      ]} />)}
    </>
  );
}
