/**
 * Timezone-aware clock (cahier R7/R8: "Contrôle sur l'horloge serveur, jamais
 * celle du client").
 *
 * All business "today/now" decisions run through now() and the clinic's own
 * timezone — the whole platform lives in Africa/Ouagadougou (UTC+0, no DST),
 * but the helpers are generic for any IANA zone.
 *
 * Tests may freeze the clock with setClock(): production code never does.
 */

let override: Date | null = null;

/** Freeze (Date) or unfreeze (null) the server clock. Test-only. */
export function setClock(date: Date | null): void {
  override = date;
}

export function now(): Date {
  return override ?? new Date();
}

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(timeZone: string): Intl.DateTimeFormat {
  let f = formatters.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    });
    formatters.set(timeZone, f);
  }
  return f;
}

export interface ZonedParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
}

export function zonedParts(date: Date, timeZone: string): ZonedParts {
  const parts = formatter(timeZone).formatToParts(date);
  const pick = (type: string): number => {
    const value = parts.find((p) => p.type === type)?.value ?? '0';
    return Number(value);
  };
  return { year: pick('year'), month: pick('month'), day: pick('day'), hour: pick('hour'), minute: pick('minute') };
}

/** 'YYYY-MM-DD' of the given instant in the given timezone. */
export function zonedDay(date: Date, timeZone: string): string {
  const p = zonedParts(date, timeZone);
  return `${p.year}-${pad2(p.month)}-${pad2(p.day)}`;
}

/** Minutes since local midnight in the given timezone. */
export function zonedMinutes(date: Date, timeZone: string): number {
  const p = zonedParts(date, timeZone);
  return p.hour * 60 + p.minute;
}

/** 0 = Sunday … 6 = Saturday, computed from a 'YYYY-MM-DD' string (UTC-safe). */
export function weekdayOfDate(day: string): number {
  const [y, m, d] = day.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

// ---------- HH:MM helpers (zero-padded, so lexicographic order = time order) ----------

export const HHMM_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;

export function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

export function hhmmToMinutes(value: string): number {
  const [h, m] = value.split(':').map(Number) as [number, number];
  return h * 60 + m;
}

export function minutesToHHMM(total: number): string {
  return `${pad2(Math.floor(total / 60))}:${pad2(total % 60)}`;
}

/** Shifts a 'YYYY-MM-DD' string by n days. */
export function shiftDay(day: string, deltaDays: number): string {
  const [y, m, d] = day.split('-').map(Number) as [number, number, number];
  const shifted = new Date(Date.UTC(y, m - 1, d + deltaDays));
  return `${shifted.getUTCFullYear()}-${pad2(shifted.getUTCMonth() + 1)}-${pad2(shifted.getUTCDate())}`;
}

export function daysBetween(fromDay: string, toDay: string): number {
  const [fy, fm, fd] = fromDay.split('-').map(Number) as [number, number, number];
  const [ty, tm, td] = toDay.split('-').map(Number) as [number, number, number];
  return Math.round((Date.UTC(ty, tm - 1, td) - Date.UTC(fy, fm - 1, fd)) / 86_400_000);
}

/**
 * Is the clinic open at `date` in its own timezone (cahier R8)?
 * open <= t < close, with one entry per weekday in clinic.openingHours.
 */
export function isClinicOpen(
  openingHours: { weekday: number; open: string; close: string }[],
  weekday: number,
  minutes: number,
): boolean {
  return openingHours.some((h) => {
    if (h.weekday !== weekday) return false;
    const open = hhmmToMinutes(h.open);
    const close = hhmmToMinutes(h.close);
    return minutes >= open && minutes < close;
  });
}
