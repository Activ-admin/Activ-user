import { useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { CalendarDays, ChevronLeft, ChevronRight, X } from 'lucide-react';
import './FeeCalendar.css';

const pad = (n: number) => String(n).padStart(2, '0');
const dateKey = (d: Date) => [d.getFullYear(), pad(d.getMonth() + 1), pad(d.getDate())].join('-');
const dateLabel = (d: Date) => d.toLocaleDateString('en-GB', {
  day: 'numeric', month: 'short', year: 'numeric',
});

export function FeeCalendar({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [month, setMonth] = useState(new Date());
  const [day, setDay] = useState('');
  const [hour, setHour] = useState('');
  const [minute, setMinute] = useState('');
  const [pm, setPm] = useState(false);
  const year = month.getFullYear();
  const index = month.getMonth();
  const first = (new Date(year, index, 1).getDay() + 6) % 7;
  const days = new Date(year, index + 1, 0).getDate();
  const today = dateKey(new Date());

  function open() {
    const initial = value ? new Date(value) : new Date();
    setMonth(initial);
    setDay(dateKey(initial));
    setHour(pad(initial.getHours() % 12 || 12));
    setMinute(pad(initial.getMinutes()));
    setPm(initial.getHours() >= 12);
    dialog.current?.showModal();
  }

  function finish(next: string) {
    onChange(next);
    dialog.current?.close();
  }

  return (
    <div className="fee-date-field">
      <label htmlFor="fee-date">Effective from</label>
      <button type="button" id="fee-date" className="input-control" aria-haspopup="dialog" onClick={open}>
        {value ? new Date(value).toLocaleString('en-IN', {
          day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: true,
        }) : 'Immediately'}
        <CalendarDays size={18} aria-hidden="true" />
      </button>
      {createPortal(
        <dialog className="fee-calendar" ref={dialog} aria-label="Choose effective date and time"
          onCancel={e => e.stopPropagation()}
          onClick={e => { if (e.target === e.currentTarget) dialog.current?.close(); }}>
          <form onSubmit={e => {
            e.preventDefault();
            e.stopPropagation();
            finish(day + 'T' + pad(Number(hour) % 12 + (pm ? 12 : 0)) + ':' + pad(Number(minute)));
          }}>
            <div className="calendar-row">
              <button type="button" aria-label="Previous month" onClick={() => setMonth(new Date(year, index - 1, 1))}><ChevronLeft size={18} /></button>
              <strong aria-live="polite">{month.toLocaleString('en-GB', {month:'long', year:'numeric'})}</strong>
              <button type="button" aria-label="Next month" onClick={() => setMonth(new Date(year, index + 1, 1))}><ChevronRight size={18} /></button>
              <button type="button" aria-label="Close calendar" onClick={() => dialog.current?.close()}><X size={18} /></button>
            </div>
            <div className="calendar-days">
              {['Mo','Tu','We','Th','Fr','Sa','Su'].map(d => <span key={d}>{d}</span>)}
              {Array.from({length:days}, (_, i) => {
                const date = new Date(year, index, i + 1);
                const key = dateKey(date);
                return <button key={key} type="button" aria-label={dateLabel(date)}
                  aria-current={key === today ? 'date' : undefined} aria-pressed={day === key}
                  style={i === 0 ? {gridColumnStart:first + 1} : undefined}
                  onClick={() => setDay(key)}>{i + 1}</button>;
              })}
            </div>
            <div className="calendar-row">
              <strong>{day && dateLabel(new Date(day + 'T12:00'))}</strong>
              <input aria-label="Hour" type="number" min="1" max="12" required value={hour} onChange={e => setHour(e.target.value)} />
              <span>:</span>
              <input aria-label="Minute" type="number" min="0" max="59" required value={minute} onChange={e => setMinute(e.target.value)} />
              {['AM','PM'].map(period => <button type="button" key={period} aria-pressed={pm === (period === 'PM')}
                onClick={() => setPm(period === 'PM')}>{period}</button>)}
            </div>
            <div className="calendar-row">
              <button type="button" onClick={() => finish('')}>Clear</button>
              <button type="button" onClick={() => { setMonth(new Date()); setDay(today); }}>Today</button>
              <button type="submit" className="calendar-apply">Apply</button>
            </div>
          </form>
        </dialog>, document.body)}
    </div>
  );
}
