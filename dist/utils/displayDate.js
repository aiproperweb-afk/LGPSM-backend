"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.displayDateTime = exports.displayDay = void 0;
const env_1 = require("../config/env");
// Dates written to people (notices, emails, PDFs) are day first, dd-mm-yyyy, in the platform's time zone: "07-12-2026, 6:30 PM"
const parts = (d, timeZone) => {
    const p = new Intl.DateTimeFormat('en-GB', { timeZone, day: '2-digit', month: '2-digit', year: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true }).formatToParts(d);
    const g = (t) => p.find((x) => x.type === t)?.value ?? '';
    return { day: `${g('day')}-${g('month')}-${g('year')}`, time: `${g('hour')}:${g('minute')} ${g('dayPeriod').toUpperCase()}` };
};
/** "07-12-2026" */
const displayDay = (d, timeZone = env_1.env.APP_TIMEZONE) => parts(d, timeZone).day;
exports.displayDay = displayDay;
/** "07-12-2026, 6:30 PM" */
const displayDateTime = (d, timeZone = env_1.env.APP_TIMEZONE) => {
    const x = parts(d, timeZone);
    return `${x.day}, ${x.time}`;
};
exports.displayDateTime = displayDateTime;
