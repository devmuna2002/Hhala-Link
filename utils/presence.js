// User presence: online / offline / last seen, derived from profiles.last_seen.
// The app heartbeats every minute while active; the server throttles writes
// to one per 2 minutes. ONLINE_WINDOW_MS (5 min) absorbs that skew so an
// active user always reads as online.

// Last-seen timestamps arrive as ISO strings or MySQL 'YYYY-MM-DD HH:MM:SS'
// (naive = UTC). Normalize before comparing so device TZ never skews it.
export function parseSeenAt(value) {
  if (!value) return NaN;
  let s = String(value).trim();
  if (!s) return NaN;
  if (/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}/.test(s)) {
    s = s.replace(' ', 'T');
    if (!(/[zZ]|[+-]\d{2}:?\d{2}$/.test(s))) s += 'Z';
  }
  const t = Date.parse(s);
  return Number.isFinite(t) ? t : NaN;
}

export const ONLINE_WINDOW_MS = 5 * 60 * 1000;

export function isOnline(lastSeen, now = Date.now()) {
  const t = parseSeenAt(lastSeen);
  if (!Number.isFinite(t)) return false;
  const age = now - t;
  return age >= 0 && age <= ONLINE_WINDOW_MS;
}

// Short status line for headers and profile bylines.
export function lastSeenText(lastSeen, now = Date.now()) {
  const t = parseSeenAt(lastSeen);
  if (!Number.isFinite(t)) return '';
  const age = now - t;
  if (age < 0) return '';
  if (age <= ONLINE_WINDOW_MS) return 'Online';
  const mins = Math.floor(age / 60000);
  if (mins < 60) return `Last seen ${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `Last seen ${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `Last seen ${days}d ago`;
  return `Last seen ${new Date(t).toLocaleDateString()}`;
}
