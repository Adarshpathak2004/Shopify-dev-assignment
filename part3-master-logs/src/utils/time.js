/** Time helpers. Storage is always UTC ISO; IST (Asia/Kolkata, UTC+05:30, no DST) is for input/display only. */
const IST_OFFSET_MIN = 330;

const istFormatter = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'medium', hour12: false });
const formatIst = (iso) => (iso ? istFormatter.format(new Date(iso)) + ' IST' : '');

/**
 * Parse user supplied date-time. A value WITHOUT zone info (e.g. "2026-11-27T10:00" or "2026-11-27")
 * is interpreted as IST; values with Z / ±hh:mm are honoured. Returns UTC ISO or null.
 */
function parseToUtcIso(input) {
  if (!input) return null;
  const s = String(input).trim();
  const hasZone = /(Z|[+-]\d{2}:?\d{2})$/i.test(s);
  let d;
  if (hasZone) d = new Date(s);
  else {
    const m = s.match(/^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?$/);
    if (!m) return null;
    const [, y, mo, da, h = '0', mi = '0', se = '0'] = m;
    d = new Date(Date.UTC(+y, +mo - 1, +da, +h, +mi, +se) - IST_OFFSET_MIN * 60000);
  }
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

/** IST wall-clock parts for a UTC instant (for deployment-window checks). */
function istParts(date) {
  const shifted = new Date(new Date(date).getTime() + IST_OFFSET_MIN * 60000);
  const isoDow = shifted.getUTCDay() === 0 ? 7 : shifted.getUTCDay();
  return { isoDow, minutes: shifted.getUTCHours() * 60 + shifted.getUTCMinutes() };
}

function insideDeployWindow(date, { days, start, end }) {
  const [a, b] = days.split('-').map(Number);
  const lo = a; const hi = b ?? a;
  const { isoDow, minutes } = istParts(date);
  const toMin = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));
  return isoDow >= lo && isoDow <= hi && minutes >= toMin(start) && minutes < toMin(end);
}

const toUtcIso = (v) => { const d = new Date(v); return Number.isNaN(d.getTime()) ? null : d.toISOString(); };

module.exports = { formatIst, parseToUtcIso, insideDeployWindow, istParts, toUtcIso };

