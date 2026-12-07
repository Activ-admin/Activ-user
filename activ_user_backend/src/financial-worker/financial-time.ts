const IST_OFFSET_MINUTES = 330;
const DAY_MS = 86_400_000;

function localParts(at: Date) {
  const shifted = new Date(at.getTime() + IST_OFFSET_MINUTES * 60_000);
  return {
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth() + 1,
    day: shifted.getUTCDate(),
    minutes: shifted.getUTCHours() * 60 + shifted.getUTCMinutes(),
  };
}

function dateKey(year: number, month: number, day: number): string {
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

export function addCalendarDays(key: string, days: number): string {
  const [year, month, day] = key.split("-").map(Number);
  const next = new Date(Date.UTC(year, month - 1, day) + days * DAY_MS);
  return dateKey(
    next.getUTCFullYear(),
    next.getUTCMonth() + 1,
    next.getUTCDate(),
  );
}

export function accountingDateForCapture(
  at: Date,
  cutoffMinutes: number,
): string {
  if (
    !Number.isInteger(cutoffMinutes) ||
    cutoffMinutes < 0 ||
    cutoffMinutes > 1439
  )
    throw new RangeError("Invalid financial cutoff");
  const local = localParts(at);
  const key = dateKey(local.year, local.month, local.day);
  return local.minutes > cutoffMinutes ? addCalendarDays(key, 1) : key;
}

export function closeDeadlineUtc(
  accountingDate: string,
  cutoffMinutes: number,
): Date {
  const [year, month, day] = accountingDate.split("-").map(Number);
  const utc =
    Date.UTC(year, month - 1, day, 0, cutoffMinutes) -
    IST_OFFSET_MINUTES * 60_000;
  return new Date(utc);
}

export function addWorkingDays(
  startDate: string,
  count: number,
  holidays: ReadonlySet<string>,
): string {
  if (!Number.isInteger(count) || count < 0)
    throw new RangeError("Invalid working-day count");
  let date = startDate;
  let remaining = count;
  while (remaining > 0) {
    date = addCalendarDays(date, 1);
    const day = new Date(`${date}T00:00:00.000Z`).getUTCDay();
    if (day !== 0 && day !== 6 && !holidays.has(date)) remaining -= 1;
  }
  return date;
}

export function settlementEligibilityAt(
  capturedAt: Date,
  cutoffMinutes: number,
  workingDays: number,
  holidays: ReadonlySet<string>,
): Date {
  const start = accountingDateForCapture(capturedAt, cutoffMinutes);
  const eligibleDate = addWorkingDays(start, workingDays, holidays);
  return closeDeadlineUtc(eligibleDate, cutoffMinutes);
}
