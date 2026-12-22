// Open times. Each provider has weekly hours; each service has a length. A time is open when the
// whole appointment fits inside the provider's hours and doesn't touch another booking or blocked
// time, and it's far enough ahead. The times offered to patients come only from here.
import { local, at, addDays } from './when.js';

const MIN = 6e4;
const overlaps = (a0, a1, b0, b1) => a0 < b1 && b0 < a1;

/** Is the provider free from start to end (ms)? */
export function free(providerId, start, end, { appointments, blocks, ignore = null }) {
  if (appointments.some((a) => a.id !== ignore && a.providerId === providerId && a.status !== 'cancelled' && overlaps(start, end, Date.parse(a.start), Date.parse(a.end)))) return false;
  return !blocks.some((b) => (!b.providerId || b.providerId === providerId) && overlaps(start, end, Date.parse(b.start), Date.parse(b.end)));
}

/**
 * The next open times for a service, earliest first: [{ start, end, providerId }] as ISO times.
 * from: look from this time (ms). limit: how many. providerId: only this provider.
 */
export function openSlots({ now, settings, services, providers, appointments, blocks, typeId, providerId = null, from = now, limit = 6 }) {
  const svc = services.find((s) => s.id === typeId);
  if (!svc) return [];
  const tz = settings.tz, dur = svc.minutes * MIN, step = (settings.step || 15) * MIN;
  const earliest = Math.max(from, now + settings.minNoticeHours * 60 * MIN);
  const last = now + settings.maxDays * 24 * 60 * MIN;
  const who = providers.filter((p) => p.active !== false && p.services.includes(typeId) && (!providerId || p.id === providerId));
  const out = [];
  let date = local(earliest, tz).date;
  for (let i = 0; i <= settings.maxDays + 1 && out.length < limit; i++, date = addDays(date, 1)) {
    const wd = local(at(date, '12:00', tz), tz).weekday;
    const day = [];
    for (const p of who) {
      for (const [s, e] of p.hours[wd] ?? []) {
        const end = at(date, e, tz);
        for (let t = at(date, s, tz); t + dur <= end; t += step) {
          if (t < earliest || t > last) continue;
          if (free(p.id, t, t + dur, { appointments, blocks })) day.push({ start: t, end: t + dur, providerId: p.id });
        }
      }
    }
    day.sort((a, b) => a.start - b.start || who.findIndex((p) => p.id === a.providerId) - who.findIndex((p) => p.id === b.providerId));
    for (const x of day) { if (out.length >= limit) break; out.push({ start: new Date(x.start).toISOString(), end: new Date(x.end).toISOString(), providerId: x.providerId }); }
  }
  return out;
}

/** Checks weekly hours like { 1: [['09:00', '17:00']] }. Returns an error message or ''. */
export function checkHours(hours) {
  const T = /^([01]\d|2[0-3]):[0-5]\d$/;
  for (const [d, ranges] of Object.entries(hours ?? {})) {
    if (!/^[0-6]$/.test(d) || !Array.isArray(ranges)) return 'Hours are given for each day of the week, 0 (Sunday) to 6 (Saturday).';
    for (const r of ranges) if (!Array.isArray(r) || !T.test(r[0]) || !T.test(r[1]) || r[0] >= r[1]) return 'Write hours like 09:00 to 17:00, with the start before the end.';
  }
  return '';
}
