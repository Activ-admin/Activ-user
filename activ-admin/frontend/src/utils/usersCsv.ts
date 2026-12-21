type Customer = {
  activId: string;
  name?: string | null;
  phoneE164: string;
  email?: string | null;
  status: string;
  createdAt: string;
};

const indiaDate = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit',
});

export function csvCell(value?: string | null) {
  const text = value ?? '';
  // Keep spreadsheet formulas inert and international phone numbers as text.
  const prefix = /^\s*[=+@-]/.test(text) ? "'" : '';
  return '"' + prefix + text.replaceAll('"', '""') + '"';
}

export function usersCsv(users: Customer[]) {
  const rows = users.map(user => [
    user.activId, user.name, user.phoneE164, user.email, 'User', user.status,
    indiaDate.format(new Date(user.createdAt)),
  ].map(csvCell).join(','));
  rows.unshift('ACTIV ID,Name,Phone,Email,Role,Status,Joined (IST)');
  return '\uFEFF' + rows.join('\r\n') + '\r\n';
}
