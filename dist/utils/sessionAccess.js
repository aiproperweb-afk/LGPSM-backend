"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.inSomeSessionFilter = void 0;
exports.accessSessionIdFor = accessSessionIdFor;
exports.inviteeAllowedInSession = inviteeAllowedInSession;
exports.mergeSessionAccess = mergeSessionAccess;
exports.inviteesAllowedFilter = inviteesAllowedFilter;
const Session_1 = require("../models/Session");
// A session that keeps the same invitees as another session ("COPY_SESSION") has no invitee list of
// its own: access is decided by the source session's list.
function accessSessionIdFor(session) {
    if (session.inviteeSource === Session_1.InviteeSource.COPY_SESSION && session.sourceSessionId) {
        return String(session.sourceSessionId);
    }
    return String(session._id);
}
// Invitees without explicit session rules may attend every session
function inviteeAllowedInSession(invitee, session) {
    if (!invitee.sessionAccess || invitee.sessionAccess.length === 0)
        return true;
    const target = accessSessionIdFor(session);
    const entry = invitee.sessionAccess.find((sa) => String(sa.sessionId) === target);
    return !!entry && entry.allowed !== false;
}
/**
 * A guest's session rules after a change to SOME sessions: every session not named keeps what it had. A guest with no written rules
 * attends every session, so nothing needs writing when access is only given; before access is taken away their rules are written out.
 */
function mergeSessionAccess(current, changes, eventSessions) {
    const rules = new Map();
    if (current && current.length > 0) {
        current.forEach((a) => rules.set(String(a.sessionId), a.allowed !== false));
    }
    else {
        if (changes.every((c) => c.allowed))
            return [];
        eventSessions.forEach((s) => rules.set(accessSessionIdFor(s), true));
    }
    changes.forEach((c) => rules.set(c.sessionId, c.allowed));
    return Array.from(rules, ([sessionId, allowed]) => ({ sessionId, allowed }));
}
// MongoDB filter for invitees allowed into a session (used for counts)
function inviteesAllowedFilter(session) {
    const target = accessSessionIdFor(session);
    return {
        $or: [
            { sessionAccess: { $size: 0 } },
            { sessionAccess: { $elemMatch: { sessionId: target, allowed: true } } }
        ]
    };
}
// MongoDB filter for guests who can still attend something: no written rules (allowed everywhere) or at least one rule switched on.
// A guest whose only session was deleted keeps a switched-off rule and is in no session, so the event totals leave them out.
const inSomeSessionFilter = () => ({
    $or: [{ 'sessionAccess.0': { $exists: false } }, { sessionAccess: { $elemMatch: { allowed: { $ne: false } } } }],
});
exports.inSomeSessionFilter = inSomeSessionFilter;
