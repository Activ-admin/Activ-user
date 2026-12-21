import { useEffect, useState } from 'react';
import { AdminApi, type AppFaq, type AppPolicy } from '../apiClient';
import { formatIndiaDateTime } from '../utils/indiaDate';
import './ContentScreen.css';
import { CalendarX2, CalendarClock, Wallet, UserRoundX } from 'lucide-react';

const policyIcons = [CalendarX2, CalendarClock, Wallet, UserRoundX];

const booking = {
  'cancellation-policy': 'Cancellation Policy',
  'booking-policy': 'Reschedule Policy',
  'refund-policy': 'Refund Policy',
  'no-show-policy': 'No-show Policy',
};
const titles: Record<string, string> = {
  'privacy-policy': 'Privacy Policy',
  ...booking,
  'terms-of-service': 'Terms & Conditions',
  faqs: 'FAQs',
};
const tabs = ['privacy-policy', 'booking-policy', 'terms-of-service', 'faqs'];
type Item = AppPolicy | AppFaq;
type Editor = { id?: string; title: string; body: string; version: string; order: number; live?: boolean };
const message = (error: unknown) => error instanceof Error ? error.message : 'Request failed. Please try again.';

export default function ContentScreen() {
  const [type, setType] = useState(tabs[0]);
  const [items, setItems] = useState<Item[]>([]);
  const [editor, setEditor] = useState<Editor | null>(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [refresh, setRefresh] = useState(0);
  const faq = type === 'faqs';
  const live = items.filter(i => i.status === 'PUBLISHED' && i.publishedAt)
    .sort((a,b) => Date.parse(b.publishedAt!) - Date.parse(a.publishedAt!))[0];

  useEffect(() => {
    let active = true;
    setBusy(true);
    setItems([]);
    setError('');
    const request = faq ? AdminApi.getFaqs() : AdminApi.getPolicies().then(rows => rows.filter(row => row.type === type));
    request.then(rows => { if (active) setItems(rows); })
      .catch(e => { if (active) setError(message(e)); })
      .finally(() => { if (active) setBusy(false); });
    return () => { active = false; };
  }, [type, faq, refresh]);

  function changeType(next: string) {
    if (type === next || (editor && !window.confirm('Discard unsaved changes?'))) return;
    setEditor(null);
    setNotice('');
    setType(next);
  }

  async function edit(item?: Item) {
    setNotice('');
    setError('');
    setBusy(true);
    try {
      if (item && 'question' in item) {
        setEditor({ id: item.id, title: item.question, body: item.answer, order: item.sortOrder,
          version: '', live: item.status === 'PUBLISHED' });
      } else {
        const policy = item ? await AdminApi.getPolicy(item.id) : null;
        const draft = policy?.status === 'DRAFT' ? policy : null;
        let n = items.length + 1;
        while (items.some(row => 'version' in row && row.version === 'v' + n)) n++;
        setEditor({ id: draft?.id, title: policy?.title ?? (faq ? '' : titles[type]),
          body: policy?.body ?? '', version: draft?.version ?? 'v' + n,
          order: Math.max(0, ...items.map(i => 'sortOrder' in i ? i.sortOrder : 0)) + 1 });
      }
    } catch (e) { setError(message(e)); }
    finally { setBusy(false); }
  }

  async function mutate(action: () => Promise<unknown>, success: string) {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await action();
      setEditor(null);
      setNotice(success);
      setRefresh(n => n + 1);
    } catch (e) {
      setError(message(e));
      setBusy(false);
    }
  }

  function save(data: Editor) {
    const title = data.title.trim();
    const body = data.body.trim();
    if (data.live && !window.confirm('Update this FAQ in the user app now?')) return;
    void mutate(() => faq
      ? AdminApi.saveFaq({ question: title, answer: body, sortOrder: data.order }, data.id)
      : AdminApi.savePolicy({ type, title, body, version: data.version.trim() }, data.id),
      data.live ? 'FAQ updated in the app.' : data.id ? 'Changes saved.' : 'Draft saved. Publish it when ready.');
  }

  function status(item: Item, publish: boolean) {
    const name = 'question' in item ? item.question : item.title + ' (' + item.version + ')';
    if (!window.confirm(publish ? 'Publish “' + name + '” to the user app?' : 'Archive “' + name + '”?')) return;
    void mutate(() => AdminApi.setContentStatus(faq ? 'faqs' : 'policies', item.id, publish ? 'PUBLISHED' : 'ARCHIVED'),
      publish ? 'Published to the user app.' : 'Archived.');
  }

  return (
    <div className="app-content">
      <header className="page-header">
        <div><h1 className="page-title">Content</h1><p>Manage policies and FAQs for the ACTIV user app.</p></div>
        <button className="btn" disabled={busy || !!editor} onClick={() => setRefresh(n => n + 1)}>Refresh</button>
      </header>
      <div className="content-sections" role="group" aria-label="Content sections">
        {tabs.map(key => <button key={key} disabled={busy}
          aria-pressed={key === 'booking-policy' ? type in booking : type === key}
          onClick={() => changeType(key)}>{key === 'booking-policy' ? 'Booking Policies' : titles[key]}</button>)}
      </div>
      {type in booking && <div className="booking-types" role="group" aria-label="Booking policies">
        {Object.entries(booking).map(([key, name], index) => {
          const Icon = policyIcons[index];
          return <button key={key} disabled={busy} aria-pressed={type === key}
            onClick={() => changeType(key)}>
            <Icon size={17} aria-hidden="true" />{name}
          </button>;
        })}
      </div>}
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      {editor ? (
        <form className="glass-card content-form" onSubmit={event => { event.preventDefault(); save(editor); }}>
          <h2>{faq ? editor.id ? 'Edit FAQ' : 'New FAQ' : titles[type] + ' draft'}</h2>
          <div className="content-fields">
            <label>{faq ? 'Question' : 'Title'}
              <input required className="input-control" value={editor.title} onChange={e => setEditor({...editor, title:e.target.value})}/>
            </label>
            {faq ? <label>Display order<input className="input-control" type="number" step="1" required
              value={editor.order} onChange={e => setEditor({...editor, order:Number(e.target.value)})}/></label>
              : <label>Version<input required className="input-control" disabled={!!editor.id}
                value={editor.version} onChange={e => setEditor({...editor, version:e.target.value})}/></label>}
          </div>
          <label>{faq ? 'Answer' : 'Policy text'}
            <textarea className="input-control" required rows={faq ? 6 : 15} value={editor.body}
              onChange={e => setEditor({...editor, body:e.target.value})}/>
          </label>
          <div className="content-actions">
            <button className="btn btn-primary" disabled={busy || !editor.title.trim() || !editor.body.trim() || (!faq && !editor.version.trim())}>
              {editor.live ? 'Update live FAQ' : faq && editor.id ? 'Save changes' : 'Save draft'}
            </button>
            <button type="button" className="btn" disabled={busy} onClick={() => { setEditor(null); setError(''); }}>Cancel</button>
          </div>
        </form>
      ) : (
        <section className="glass-card">
          <div className="content-row">
            <div><h2>{titles[type]}</h2>
              <p>{faq ? 'Lower display numbers appear first.' : 'The latest published version appears in the app.'}</p>
            </div>
            <button className="btn btn-primary" disabled={busy || (!!error && !items.length)}
              onClick={() => edit(faq ? undefined : live)}>{faq ? 'Add FAQ' : live ? 'Edit as new version' : 'Create draft'}</button>
          </div>
          {busy && <p className="content-row">Loading…</p>}
          {!busy && !items.length && !error && <p className="content-row">{type === 'no-show-policy'
            ? 'The app uses its built-in no-show rules until you publish a version.' : 'No entries yet.'}</p>}
          {items.map(item => {
            const current = faq ? item.status === 'PUBLISHED' : item.id === live?.id;
            return <article className="content-row" key={item.id}>
              <div>
                <small className={current ? 'live' : ''}>{current ? 'Live' : item.status === 'PUBLISHED' ? 'Previous version' : item.status}
                  {' · '}{'version' in item ? item.version : 'Order ' + item.sortOrder} · Updated {formatIndiaDateTime(item.updatedAt)}</small>
                <h3>{'question' in item ? item.question : item.title}</h3>
                {'answer' in item && <p>{item.answer}</p>}
              </div>
              <div className="content-actions">
                <button className="btn" disabled={busy} onClick={() => edit(item)}>
                  {faq ? 'Edit' : item.status === 'DRAFT' ? 'Edit draft' : 'View / copy'}
                </button>
                {!current && <button className="btn btn-primary" disabled={busy} onClick={() => status(item,true)}>Publish</button>}
                {(faq || !current) && item.status !== 'ARCHIVED' && <button className="btn" disabled={busy} onClick={() => status(item,false)}>Archive</button>}
              </div>
            </article>;
          })}
        </section>
      )}
    </div>
  );
}
