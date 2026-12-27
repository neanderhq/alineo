/**
 * The one way a date reads in the app: "Jan 1, 2027". The locale is fixed, like the app's text, so pages,
 * date fields, notifications and emails agree in every browser. Day values stay YYYY-MM-DD underneath.
 */
const LOCALE = "en-US";
const DAY = { year: "numeric", month: "short", day: "numeric" } as const;

/** Takes a day (YYYY-MM-DD), which never shifts with the time zone, or a full timestamp. */
export function formatDate(value: string | null) {
  if (!value) return "—";
  const day = value.length === 10;
  const date = new Date(day ? `${value}T00:00:00Z` : value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleDateString(LOCALE, day ? { ...DAY, timeZone: "UTC" } : DAY);
}

export function formatDateTime(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString(LOCALE, { ...DAY, hour: "numeric", minute: "2-digit" });
}

/** The heading above a calendar month, from any day in it: "Jan 2027". */
export function formatMonth(day: string) {
  return new Date(`${day}T00:00:00Z`).toLocaleDateString(LOCALE, { month: "short", year: "numeric", timeZone: "UTC" });
}
