"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.effectiveAdmission = effectiveAdmission;
exports.sessionAdmission = sessionAdmission;
exports.admissionState = admissionState;
exports.formatAdmissionTime = formatAdmissionTime;
exports.validateAdmissionInput = validateAdmissionInput;
const displayDate_1 = require("./displayDate");
const env_1 = require("../config/env");
const asDate = (v) => {
    if (v === null || v === undefined || v === '')
        return null;
    const d = v instanceof Date ? v : new Date(v);
    return Number.isNaN(d.getTime()) ? null : d;
};
function effectiveAdmission(event) {
    const explicitOpen = asDate(event.admission?.opensAt);
    const explicitClose = asDate(event.admission?.closesAt);
    const opensAt = explicitOpen ?? asDate(event.schedule?.start);
    const closesAt = explicitClose ?? asDate(event.schedule?.end);
    if (!opensAt || !closesAt)
        return null;
    return { opensAt, closesAt, opensAtIsDefault: !explicitOpen, closesAtIsDefault: !explicitClose };
}
/**
 * A session admits from its own start to its own end (or its own check-in times). The one exception: when the event's check-in was set to
 * open early (or close late), a session that begins with the event (or ends with it) follows the event, so early doors still work.
 */
function sessionAdmission(session, event) {
    const own = effectiveAdmission(session);
    // times that cover nothing (old records with the same start and end) are not a window: only the event's applies
    if (!own || (own.opensAtIsDefault && own.closesAtIsDefault && own.opensAt >= own.closesAt))
        return null;
    if (!event)
        return own;
    const eventStart = asDate(event.schedule?.start);
    const eventEnd = asDate(event.schedule?.end);
    const early = asDate(event.admission?.opensAt);
    const late = asDate(event.admission?.closesAt);
    if (own.opensAtIsDefault && early && eventStart && early < own.opensAt && own.opensAt <= eventStart)
        own.opensAt = early;
    if (own.closesAtIsDefault && late && eventEnd && late > own.closesAt && own.closesAt >= eventEnd)
        own.closesAt = late;
    return own;
}
function admissionState(window, now) {
    if (now.getTime() < window.opensAt.getTime())
        return 'NOT_OPEN';
    if (now.getTime() >= window.closesAt.getTime())
        return 'CLOSED';
    return 'OPEN';
}
/** "31-10-2026, 9:00 AM IST", written in the platform timezone so staff read the same wall-clock time as the organizer. */
function formatAdmissionTime(d) {
    const zone = new Intl.DateTimeFormat('en-IN', { timeZone: env_1.env.APP_TIMEZONE, timeZoneName: 'short' }).formatToParts(d).find((x) => x.type === 'timeZoneName')?.value;
    return `${(0, displayDate_1.displayDateTime)(d)}${zone ? ` ${zone}` : ''}`;
}
/** Rule for what an organizer may save. Returns an error message, or null when acceptable. */
function validateAdmissionInput(schedule, admission) {
    if (!admission)
        return null;
    for (const key of ['opensAt', 'closesAt']) {
        const raw = admission[key];
        if (raw !== null && raw !== undefined && raw !== '' && !asDate(raw))
            return 'Check-in times must be valid dates.';
    }
    const w = effectiveAdmission({ schedule, admission });
    if (!w)
        return null;
    if (w.opensAt.getTime() >= w.closesAt.getTime())
        return 'Check-in must open before it closes.';
    return null;
}
