// RFC 3339 with Z, +HH:MM or the compact +HHMM offset; every other form is rejected.
const RFC3339 = /^(\d{4})-(\d{2})-(\d{2})[Tt](\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?(?:[Zz]|([+-])(\d{2}):?(\d{2}))$/;

// An exact UTC instant as whole seconds and fraction digits, so that no accepted --now rounds or aliases.
// It checks the calendar without Date normalisation and rejects leap seconds, so that each text maps to one instant.
export function instantOf(text) {
  const m = typeof text === 'string' ? text.match(RFC3339) : null;
  if (!m) return null;
  const [y, mo, d, h, mi, sec] = m.slice(1, 7).map(Number);
  const leap = y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][mo - 1];
  const [oh, om] = [Number(m[9] ?? 0), Number(m[10] ?? 0)];
  if (!days || d < 1 || d > days || h > 23 || mi > 59 || sec > 59 || oh > 23 || om > 59) return null;
  const offset = (m[8] === '-' ? -1 : 1) * (oh * 60 + om) * 60;
  // setUTCFullYear keeps a four-digit year literal, so that 0099 never aliases to 1999 as Date.UTC would.
  const midnight = new Date(0);
  midnight.setUTCFullYear(y, mo - 1, d);
  return { s: midnight.getTime() / 1000 + h * 3600 + mi * 60 + sec - offset, f: m[7] ?? '' };
}
