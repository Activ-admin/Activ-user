export const parsePaise = (value: unknown): number | null => {
  if (value === null || value === undefined || value === '') return null;
  const parsed = typeof value === 'number' ? value : Number(String(value));
  return Number.isFinite(parsed) ? parsed : null;
};

export const formatPaise = (value: unknown): string => {
  const paise = parsePaise(value);
  if (paise === null) return 'Unavailable';
  return `₹${(paise / 100).toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
};

export const formatCount = (value: unknown): string => {
  const count = parsePaise(value);
  return count === null ? 'Unavailable' : count.toLocaleString('en-IN');
};
