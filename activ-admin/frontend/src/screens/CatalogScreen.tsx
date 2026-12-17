import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Plus, TicketPercent } from 'lucide-react';
import { AdminApi, type Coupon, type Redemption } from '../apiClient';
import { formatIndiaDateTime as date } from '../utils/indiaDate';
import './Coupons.css';

const money = (paise: string) =>
  (Number(paise) / 100).toLocaleString('en-IN', {
    style: 'currency',
    currency: 'INR',
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  });
const discount = (c: Coupon) => (c.percentOff ? c.percentOff + '%' : money(c.amountOffPaise ?? '0'));
const uses = (c: Coupon) => c._count.redemptions + ' / ' + (c.maxRedemptions ?? 'Unlimited');
const localDate = (time: number) => new Date(time + 330 * 60000).toISOString().slice(0, 19);
const fundingLabels: Record<string, string> = {
  PLATFORM: 'Platform',
  PARTNER: 'Partner',
  SHARED: 'Shared',
  UNCLASSIFIED: 'Unassigned',
};
const limit = 12;

function Badge({ coupon: c }: { coupon: Coupon }) {
  const label =
    c.status === 'INACTIVE'
      ? 'Inactive'
      : Date.parse(c.endsAt) <= Date.now()
        ? 'Expired'
        : Date.parse(c.startsAt) > Date.now()
          ? 'Scheduled'
          : c.maxRedemptions !== null && c._count.redemptions >= c.maxRedemptions
            ? 'Exhausted'
            : 'Active';
  return (
    <span className="badge coupon-status" data-label={label}>
      {label}
    </span>
  );
}

function History({ id }: { id: string }) {
  const [page, setPage] = useState(1);
  const [retry, setRetry] = useState(0);
  const [result, setResult] = useState<{ items: Redemption[]; total: number }>();
  const [error, setError] = useState(false);
  useEffect(() => {
    let active = true;
    setError(false);
    setResult(undefined);
    AdminApi.getCouponHistory(id, page)
      .then((data) => {
        if (active) setResult(data);
      })
      .catch(() => {
        if (active) setError(true);
      });
    return () => {
      active = false;
    };
  }, [id, page, retry]);

  if (error)
    return (
      <p role="alert">
        Could not load redemptions.{' '}
        <button className="btn" onClick={() => setRetry((r) => r + 1)}>
          Retry
        </button>
      </p>
    );
  if (!result) return <p role="status">Loading redemptions…</p>;
  if (!result.total) return <p>No redemptions yet.</p>;
  return (
    <>
      <div className="table-wrapper">
        <table>
          <thead>
            <tr>
              <th>Customer</th>
              <th>Booking</th>
              <th>Discount</th>
              <th>Redeemed (IST)</th>
            </tr>
          </thead>
          <tbody>
            {result.items.map((r) => (
              <tr key={r.id}>
                <td>{r.userName || r.userId}</td>
                <td>
                  {r.bookingCode || '—'}
                  <small>{r.status?.replace(/_/g, ' ')}</small>
                </td>
                <td>{r.discountPaise ? money(r.discountPaise) : '—'}</td>
                <td>{date(r.createdAt)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {result.total > 10 && <Pager page={page} pages={Math.ceil(result.total / 10)} change={setPage} />}
    </>
  );
}

function Pager({
  page,
  pages,
  change,
}: {
  page: number;
  pages: number;
  change: (page: number) => void;
}) {
  return (
    <div className="coupon-actions">
      <button className="btn" disabled={page === 1} onClick={() => change(page - 1)}>
        Previous
      </button>
      {page} / {pages}
      <button className="btn" disabled={page >= pages} onClick={() => change(page + 1)}>
        Next
      </button>
    </div>
  );
}

function CouponDialog({
  coupon: c,
  close,
  saved,
}: {
  coupon?: Coupon;
  close: () => void;
  saved: (message: string) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [editing, setEditing] = useState(!c);
  const [percent, setPercent] = useState(!c || c.percentOff != null);
  const [funding, setFunding] = useState(c?.discountFunding ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [now] = useState(Date.now);
  const active = c?.status === 'ACTIVE';

  useEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => node.close();
  }, []);

  async function run(request: () => Promise<unknown>, message: string) {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await request();
      saved(message);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Unable to save changes.');
      setBusy(false);
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const field = (key: string) => String(form.get(key) ?? '').trim();
    const paise = (key: string) => Math.round(Number(field(key)) * 100);
    const code = field('code').toUpperCase();
    const starts = new Date(field('start') + '+05:30');
    const ends = new Date(field('end') + '+05:30');
    if (!(starts < ends)) return setError('End time must be later than start time.');
    if (!code || /\s/.test(code)) return setError('Enter a code without spaces.');
    void run(
      () =>
        AdminApi.saveCoupon(
          {
            code,
            startsAt: starts.toISOString(),
            endsAt: ends.toISOString(),
            percentOff: percent ? Number(field('value')) : null,
            amountOffPaise: percent ? null : paise('value'),
            minBookingPaise: paise('minimum'),
            maxRedemptions: field('max') ? Number(field('max')) : null,
            perUserLimit: Number(field('user')),
            discountFunding: funding === 'UNCLASSIFIED' ? undefined : funding,
            partnerFundingBps: funding === 'SHARED' ? paise('share') : null,
          },
          c?.id,
        ),
      code + (c ? ' updated.' : ' created.'),
    );
  }

  return (
    <dialog
      ref={dialog}
      className="glass-card user-detail-modal coupon-dialog"
      aria-labelledby="coupon-title"
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) close();
      }}
      onClick={(event) => {
        if (busy || editing || event.target !== event.currentTarget) return;
        const rect = event.currentTarget.getBoundingClientRect();
        if (
          event.clientX < rect.left ||
          event.clientX > rect.right ||
          event.clientY < rect.top ||
          event.clientY > rect.bottom
        )
          close();
      }}
    >
      <button className="user-modal-close" aria-label="Close coupon" disabled={busy} onClick={close}>
        ×
      </button>
      <h2 id="coupon-title">{editing ? (c ? 'Edit coupon' : 'Create coupon') : c?.code}</h2>
      {editing ? (
        <form onSubmit={submit}>
          <fieldset className="coupon-fields" disabled={busy}>
            <label>
              Coupon code
              <input name="code" required defaultValue={c?.code} placeholder="WELCOME100" />
            </label>
            <label>
              Discount type
              <select
                value={percent ? 'percent' : 'flat'}
                onChange={(e) => setPercent(e.target.value === 'percent')}
              >
                <option value="percent">Percentage</option>
                <option value="flat">Flat amount</option>
              </select>
            </label>
            <label>
              Discount ({percent ? '%' : '₹'})
              <input
                key={String(percent)}
                name="value"
                required
                type="number"
                min={percent ? 1 : 0.01}
                step={percent ? 1 : 0.01}
                max={percent ? 100 : undefined}
                defaultValue={
                  percent
                    ? (c?.percentOff ?? '')
                    : c?.amountOffPaise
                      ? Number(c.amountOffPaise) / 100
                      : ''
                }
              />
            </label>
            <label>
              Minimum booking before fees (₹)
              <input
                name="minimum"
                required
                type="number"
                min="0"
                step="0.01"
                defaultValue={Number(c?.minBookingPaise ?? 0) / 100}
              />
            </label>
            <label>
              Starts (IST)
              <input
                type="datetime-local"
                step="1"
                name="start"
                required
                defaultValue={localDate(c ? Date.parse(c.startsAt) : now)}
              />
            </label>
            <label>
              Ends (IST)
              <input
                type="datetime-local"
                step="1"
                name="end"
                required
                defaultValue={localDate(c ? Date.parse(c.endsAt) : now + 30 * 86400000)}
              />
            </label>
            <label>
              Total uses
              <input
                type="number"
                min="1"
                name="max"
                placeholder="Unlimited"
                defaultValue={c?.maxRedemptions ?? ''}
              />
            </label>
            <label>
              Uses per customer
              <input type="number" min="1" name="user" required defaultValue={c?.perUserLimit ?? 1} />
            </label>
            <label>
              Discount funded by
              <select value={funding} required onChange={(e) => setFunding(e.target.value)}>
                <option disabled value="">
                  Choose funding source
                </option>
                {Object.entries(fundingLabels).map(([key, name]) =>
                  key !== 'UNCLASSIFIED' || c?.discountFunding === key ? (
                    <option key={key} value={key}>
                      {name}
                    </option>
                  ) : null,
                )}
              </select>
            </label>
            {funding === 'SHARED' && (
              <label>
                Partner share (%)
                <input
                  name="share"
                  type="number"
                  required
                  min="0.01"
                  max="99.99"
                  step="0.01"
                  defaultValue={c?.partnerFundingBps ? c.partnerFundingBps / 100 : ''}
                />
              </label>
            )}
          </fieldset>
          {!c && <p>New coupons are active during the selected dates.</p>}
          <div className="coupon-actions">
            <button className="btn" type="button" disabled={busy} onClick={close}>
              Cancel
            </button>
            <button className="btn btn-primary" disabled={busy}>
              {busy ? 'Saving…' : c ? 'Save changes' : 'Create coupon'}
            </button>
          </div>
        </form>
      ) : (
        c && (
          <>
            <div className="coupon-line">
              <strong>{discount(c)} off</strong>
              <Badge coupon={c} />
            </div>
            <div className="detail-grid">
              {[
                ['Starts (IST)', date(c.startsAt)],
                ['Ends (IST)', date(c.endsAt)],
                ['Minimum booking before fees', money(c.minBookingPaise)],
                ['Uses per customer', c.perUserLimit],
                ['Redemptions / limit', uses(c)],
                [
                  'Funding',
                  fundingLabels[c.discountFunding] +
                    (c.partnerFundingBps ? ' · Partner ' + c.partnerFundingBps / 100 + '%' : ''),
                ],
              ].map(([label, value]) => (
                <div className="detail-field" key={label}>
                  <span>{label}</span>
                  <strong>{value}</strong>
                </div>
              ))}
            </div>
            <div className="coupon-actions">
              <button
                className="btn"
                disabled={busy}
                onClick={() => {
                  const action = active ? 'Deactivate' : 'Activate';
                  if (window.confirm(action + ' ' + c.code + '?'))
                    void run(
                      () => AdminApi.setCouponStatus(c.id, active ? 'INACTIVE' : 'ACTIVE'),
                      c.code + (active ? ' deactivated.' : ' activated.'),
                    );
                }}
              >
                {active ? 'Deactivate' : 'Activate'}
              </button>
              <button
                className="btn btn-primary"
                disabled={busy}
                onClick={() => {
                  setEditing(true);
                  setError('');
                }}
              >
                Edit coupon
              </button>
            </div>
            <section className="user-detail-section">
              <h3>Redemption history</h3>
              <History id={c.id} />
            </section>
          </>
        )
      )}
      {error && <p role="alert">{error}</p>}
    </dialog>
  );
}

export default function CatalogScreen() {
  const [coupons, setCoupons] = useState<Coupon[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [refresh, setRefresh] = useState(0);
  const [selected, setSelected] = useState<Coupon | 'new'>();
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [notice, setNotice] = useState('');

  useEffect(() => {
    let active = true;
    setState('loading');
    AdminApi.getCoupons({ page, limit })
      .then((data) => {
        if (!active) return;
        setCoupons(data.items);
        setTotal(data.total);
        setState('ready');
      })
      .catch(() => {
        if (active) setState('error');
      });
    return () => {
      active = false;
    };
  }, [page, refresh]);

  return (
    <div className="coupons-page">
      <header className="page-header">
        <div>
          <h1 className="page-title">Coupons</h1>
          <p>Manage offers and track redemptions</p>
        </div>
        <div className="coupon-actions">
          <button
            className="btn"
            disabled={state === 'loading'}
            onClick={() => {
              setNotice('');
              setRefresh((n) => n + 1);
            }}
          >
            Refresh
          </button>
          <button className="btn btn-primary" onClick={() => setSelected('new')}>
            <Plus size={18} /> Create coupon
          </button>
        </div>
      </header>
      {notice && <p role="status">{notice}</p>}
      {state === 'loading' ? (
        <p>Loading coupons…</p>
      ) : state === 'error' ? (
        <p role="alert">Unable to load coupons. Refresh to try again.</p>
      ) : !total ? (
        <p>No coupons yet.</p>
      ) : (
        <>
          <div className="coupon-grid">
            {coupons.map((c) => (
              <button
                className="glass-card coupon-card"
                key={c.id}
                aria-haspopup="dialog"
                onClick={() => setSelected(c)}
              >
                <span className="coupon-line">
                  <TicketPercent size={22} />
                  <Badge coupon={c} />
                </span>
                <strong>{c.code}</strong>
                <b>{discount(c)} off</b>
                <span>Minimum booking · {money(c.minBookingPaise)}</span>
                <span>Ends · {date(c.endsAt)} IST</span>
                <span className="coupon-line">
                  <span>Redemptions</span>
                  <b>{uses(c)}</b>
                </span>
              </button>
            ))}
          </div>
          {total > limit && <Pager page={page} pages={Math.ceil(total / limit)} change={setPage} />}
        </>
      )}
      {selected && (
        <CouponDialog
          coupon={selected === 'new' ? undefined : selected}
          close={() => setSelected(undefined)}
          saved={(message) => {
            setNotice(message);
            setSelected(undefined);
            setRefresh((n) => n + 1);
          }}
        />
      )}
    </div>
  );
}
