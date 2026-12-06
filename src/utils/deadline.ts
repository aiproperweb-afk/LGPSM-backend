import { displayDateTime } from './displayDate';

/** "31-12-2026, 4:00 PM" in the platform's time zone: how a payment deadline is written to people */
export function deadlineLabel(date: Date | string | null | undefined): string {
  const d = date ? new Date(date) : null;
  if (!d || Number.isNaN(d.getTime())) return 'the event ends';
  return displayDateTime(d);
}
