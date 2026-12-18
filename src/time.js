// Time helpers. All stored timestamps are UTC strings: 'YYYY-MM-DD HH:MM:SS'.

export const utc = (ms) => new Date(ms).toISOString().slice(0, 19).replace('T', ' ');

export const parseUtc = (text) => Date.parse(String(text || '').replace(' ', 'T') + 'Z');

/** Minutes since a stored timestamp. Infinity if it cannot be parsed. */
export function ageMinutes(text, nowMs) {
  const t = parseUtc(text);
  return Number.isFinite(t) ? Math.floor((nowMs - t) / 60_000) : Infinity;
}

/**
 * Local date and hour in a time zone. Uses Intl, so daylight saving time
 * is handled by the runtime and never by hand-written offsets.
 */
export function localTime(ms, timeZone) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23',
  }).formatToParts(new Date(ms));
  const p = Object.fromEntries(parts.map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, month: `${p.year}-${p.month}`, hour: Number(p.hour) % 24 };
}

/** True inside quiet hours, e.g. { from: 22, until: 7 } spans midnight. */
export function isQuiet(ms, timeZone, { from, until }) {
  const { hour } = localTime(ms, timeZone);
  return from > until ? hour >= from || hour < until : hour >= from && hour < until;
}
