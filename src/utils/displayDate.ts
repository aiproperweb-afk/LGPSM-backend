import { env } from '../config/env';

// Dates written to people (notices, emails, PDFs) are day first, dd-mm-yyyy, in the platform's time zone: "07-12-2026, 6:30 PM"
const parts = (d: Date, timeZone: string) => {
  const p = new Intl.DateTimeFormat('en-GB', { timeZone, day: '2-digit', month: '2-digit', year: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true }).formatToParts(d);
  const g = (t: string) => p.find((x) => x.type === t)?.value ?? '';
  return { day: `${g('day')}-${g('month')}-${g('year')}`, time: `${g('hour')}:${g('minute')} ${g('dayPeriod').toUpperCase()}` };
};

/** "07-12-2026" */
export const displayDay = (d: Date, timeZone: string = env.APP_TIMEZONE): string => parts(d, timeZone).day;

/** "07-12-2026, 6:30 PM" */
export const displayDateTime = (d: Date, timeZone: string = env.APP_TIMEZONE): string => {
  const x = parts(d, timeZone);
  return `${x.day}, ${x.time}`;
};
