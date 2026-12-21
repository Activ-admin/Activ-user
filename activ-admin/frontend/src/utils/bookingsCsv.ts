import { AdminApi } from '../apiClient';
import { formatIndiaDateTime } from './indiaDate';
import { csvCell } from './usersCsv';

export async function downloadBookings() {
  const rows = ['Booking ID,User,Phone,Venue,Facility,Start time (IST),Amount (INR),Status'];
  const seen = new Set<string>();
  for (let page = 1; ; page++) {
    const { items, total } = await AdminApi.getBookings({ page, limit: 100 });
    for (const booking of items) {
      if (seen.has(booking.id)) throw new Error('Booking list changed during export');
      seen.add(booking.id);
      const facility = booking.slot?.facility;
      rows.push([
        booking.publicCode || booking.id, booking.user?.name, booking.user?.phoneE164,
        facility?.venue?.name, facility?.name,
        formatIndiaDateTime(booking.slot?.startsAt ?? booking.startsAt),
        (Number(booking.totalPaise) / 100).toFixed(2), booking.status,
      ].map(csvCell).join(','));
    }
    if (seen.size === total) break;
    if (!items.length || seen.size > total) throw new Error('Incomplete booking list');
  }
  const file = new Blob(['\uFEFF', rows.join('\r\n'), '\r\n'], { type: 'text/csv;charset=utf-8' });
  const link = document.createElement('a');
  link.href = URL.createObjectURL(file);
  link.download = 'bookings.csv';
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}
