import { formatIndiaDateTime } from '../utils/indiaDate';
import './AuditChanges.css';

export function fieldLabel(key: string) {
  return key.replace(/([a-z\d])([A-Z])/g, '$1 $2').split(/[_\s-]+/)
    .map(word => /^(id|ip|gst|url|faq|bps)$/i.test(word) ? word.toUpperCase()
      : word.charAt(0).toUpperCase() + word.slice(1).toLowerCase()).join(' ');
}

function fields(snapshot: unknown) {
  const rows = new Map<string, { label: string; value: unknown; field: string }>();
  function visit(value: unknown, path: string[], labels: string[]) {
    if (value && typeof value === 'object') {
      const entries = Object.entries(value);
      if (entries.length) {
        for (const [key, child] of entries) {
          const label = Array.isArray(value) ? 'Item ' + (Number(key) + 1) : fieldLabel(key);
          visit(child, [...path, key], [...labels, label]);
        }
        return;
      }
      if (!path.length) return;
    }
    rows.set(JSON.stringify(path), {
      label: labels.join(' › ') || 'Value', value, field: labels.at(-1) ?? '',
    });
  }
  if (typeof snapshot === 'string' && /^[\[{]/.test(snapshot.trim())) {
    try { snapshot = JSON.parse(snapshot); } catch { /* Keep plain text. */ }
  }
  if (snapshot != null) visit(snapshot, [], []);
  return rows;
}

function display(value: unknown, field: string) {
  if (value === undefined) return '—';
  if (value === null) return 'Not set';
  if (value === '') return 'Empty text';
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (typeof value === 'object') return Array.isArray(value) ? 'Empty list' : 'Empty record';
  const text = String(value);
  if (/^-?\d+$/.test(text) && Number.isSafeInteger(Number(text))) {
    if (field.endsWith('BPS')) return (Number(text) / 100).toFixed(2) + '%';
    if (field.endsWith('Paise')) return (Number(text) / 100).toLocaleString('en-IN', {style:'currency',currency:'INR'});
  }
  if (/^\d{4}-\d\d-\d\dT.*(Z|[+-]\d\d:\d\d)$/.test(text) && !isNaN(Date.parse(text))) {
    return formatIndiaDateTime(text, { second: '2-digit', fractionalSecondDigits: 3 }) + ' IST';
  }
  if (/^(Scope|Status|Type|Role|.* Type)$/.test(field) && /^[A-Z_]+$/.test(text)) return fieldLabel(text);
  return text;
}

export function AuditChanges({before, after}: {before: unknown; after: unknown}) {
  const old = fields(before);
  const current = fields(after);
  const keys = [...new Set([...old.keys(), ...current.keys()])];
  if (!keys.length) return <p>No field details recorded.</p>;
  const compare = old.size > 0 && current.size > 0;
  return (
    <table className="audit-changes" aria-label="Audit changes">
      <thead><tr><th>Field</th>{!!old.size && <th>Before</th>}{!!current.size && <th>After</th>}</tr></thead>
      <tbody>{keys.map(key => {
        const previous = old.get(key);
        const next = current.get(key);
        const {label, field} = (next ?? previous)!;
        const changed = compare && previous?.value !== next?.value;
        return <tr key={key} className={changed ? 'audit-changed' : undefined}>
          <th scope="row">{label.replace(/ (BPS|Paise)$/, '')}</th>
          {!!old.size && <td>{display(previous?.value, field)}</td>}
          {!!current.size && <td>{display(next?.value, field)}</td>}
        </tr>;
      })}</tbody>
    </table>
  );
}
