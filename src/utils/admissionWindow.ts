import { displayDateTime } from './displayDate';
import { env } from '../config/env';

// Admission ("check-in") window.
//
// An event has two separate notions of time: when it is *held* (`schedule`) and when guests may be *admitted*
// (`admission`). Without explicit admission values the window is the schedule itself: it opens at the scheduled
// start and closes at the scheduled end. Nothing adds a grace period after the end.
//
// All values are UTC instants; the clock is always the server's. The window is half-open: it is open at `opensAt`
// and no longer open at exactly `closesAt`. The platform timezone (APP_TIMEZONE) is used only to *write* times in
// messages; it never changes which instant a window covers.

export interface AdmissionWindow {
  opensAt: Date;
  closesAt: Date;
  /** true when the value comes from the event's schedule rather than an explicit admission setting */
  opensAtIsDefault: boolean;
  closesAtIsDefault: boolean;
}

type Source = { schedule?: { start?: Date | string | null; end?: Date | string | null } | null; admission?: { opensAt?: Date | string | null; closesAt?: Date | string | null } | null };

const asDate = (v: unknown): Date | null => {
  if (v === null || v === undefined || v === '') return null;
  const d = v instanceof Date ? v : new Date(v as string);
  return Number.isNaN(d.getTime()) ? null : d;
};

export function effectiveAdmission(event: Source): AdmissionWindow | null {
  const explicitOpen = asDate(event.admission?.opensAt);
  const explicitClose = asDate(event.admission?.closesAt);
  const opensAt = explicitOpen ?? asDate(event.schedule?.start);
  const closesAt = explicitClose ?? asDate(event.schedule?.end);
  if (!opensAt || !closesAt) return null;
  return { opensAt, closesAt, opensAtIsDefault: !explicitOpen, closesAtIsDefault: !explicitClose };
}

/**
 * A session admits from its own start to its own end (or its own check-in times). The one exception: when the event's check-in was set to
 * open early (or close late), a session that begins with the event (or ends with it) follows the event, so early doors still work.
 */
export function sessionAdmission(session: Source, event?: Source | null): AdmissionWindow | null {
  const own = effectiveAdmission(session);
  // times that cover nothing (old records with the same start and end) are not a window: only the event's applies
  if (!own || (own.opensAtIsDefault && own.closesAtIsDefault && own.opensAt >= own.closesAt)) return null;
  if (!event) return own;
  const eventStart = asDate(event.schedule?.start);
  const eventEnd = asDate(event.schedule?.end);
  const early = asDate(event.admission?.opensAt);
  const late = asDate(event.admission?.closesAt);
  if (own.opensAtIsDefault && early && eventStart && early < own.opensAt && own.opensAt <= eventStart) own.opensAt = early;
  if (own.closesAtIsDefault && late && eventEnd && late > own.closesAt && own.closesAt >= eventEnd) own.closesAt = late;
  return own;
}

export type AdmissionState = 'NOT_OPEN' | 'OPEN' | 'CLOSED';

export function admissionState(window: Pick<AdmissionWindow, 'opensAt' | 'closesAt'>, now: Date): AdmissionState {
  if (now.getTime() < window.opensAt.getTime()) return 'NOT_OPEN';
  if (now.getTime() >= window.closesAt.getTime()) return 'CLOSED';
  return 'OPEN';
}

/** "31-10-2026, 9:00 AM IST", written in the platform timezone so staff read the same wall-clock time as the organizer. */
export function formatAdmissionTime(d: Date): string {
  const zone = new Intl.DateTimeFormat('en-IN', { timeZone: env.APP_TIMEZONE, timeZoneName: 'short' }).formatToParts(d).find((x) => x.type === 'timeZoneName')?.value;
  return `${displayDateTime(d)}${zone ? ` ${zone}` : ''}`;
}

/** Rule for what an organizer may save. Returns an error message, or null when acceptable. */
export function validateAdmissionInput(
  schedule: { start?: Date | string | null; end?: Date | string | null },
  admission: { opensAt?: Date | string | null; closesAt?: Date | string | null } | null | undefined
): string | null {
  if (!admission) return null;
  for (const key of ['opensAt', 'closesAt'] as const) {
    const raw = admission[key];
    if (raw !== null && raw !== undefined && raw !== '' && !asDate(raw)) return 'Check-in times must be valid dates.';
  }
  const w = effectiveAdmission({ schedule, admission });
  if (!w) return null;
  if (w.opensAt.getTime() >= w.closesAt.getTime()) return 'Check-in must open before it closes.';
  return null;
}
