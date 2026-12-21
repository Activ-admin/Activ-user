import writeXlsxFile, { type Row } from 'write-excel-file/browser';

export function revenueWorkbook(data: { fullDate: string; revenue: number }[]) {
  const rows: Row[] = [
    ['Date', 'Customer collections after processed refunds (INR)'].map(value => ({
      value, fontWeight: 'bold' as const, backgroundColor: '#172110', color: '#B5FF00',
    })),
  ];
  for (const { fullDate, revenue } of data) {
    // Excel's 1900 date system uses serial 25569 for 1970-01-01.
    const serial = Date.parse(fullDate + 'T00:00:00Z') / 86400000 + 25569;
    rows.push([
      { value: serial, format: 'dd mmm yyyy' },
      { value: revenue, format: '#,##0.00' },
    ]);
  }
  return writeXlsxFile(rows, { columns: [{ width: 20 }, { width: 60 }] });
}
