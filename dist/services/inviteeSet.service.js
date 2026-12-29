"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.inviteeSetService = exports.listFilter = exports.listHolds = exports.lockedSetKeys = exports.neverAttempted = exports.deliveryStateOf = exports.setKeyOf = exports.ALL_SETS = exports.LEGACY_SET = void 0;
exports.loadActivity = loadActivity;
exports.lockReasonsBySet = lockReasonsBySet;
exports.withEventLock = withEventLock;
exports.listNames = listNames;
exports.restoreBlock = restoreBlock;
const sharedLock_1 = require("../utils/sharedLock");
const Session_1 = require("../models/Session");
const sessionSharing_1 = require("./sessionSharing");
const sessionAccess_1 = require("../utils/sessionAccess");
const mongoose_1 = __importDefault(require("mongoose"));
const Invitee_1 = require("../models/Invitee");
const InviteeSet_1 = require("../models/InviteeSet");
const eventLifecycle_1 = require("../utils/eventLifecycle");
const Invitation_1 = require("../models/Invitation");
const CheckIn_1 = require("../models/CheckIn");
const CredentialEvent_1 = require("../models/CredentialEvent");
const Event_1 = require("../models/Event");
const User_1 = require("../models/User");
const auditLog_service_1 = require("./auditLog.service");
const whatsapp_service_1 = require("./whatsapp.service");
const guestCount_1 = require("../utils/guestCount");
// Guests without a tracked list (added by hand, or before lists were tracked) are treated as one "earlier" list.
exports.LEGACY_SET = 'legacy';
exports.ALL_SETS = 'all';
const setKeyOf = (inv) => (inv.inviteeSetId ? String(inv.inviteeSetId) : exports.LEGACY_SET);
exports.setKeyOf = setKeyOf;
const deliveryStateOf = (a) => (a.sent ? 'SENT' : a.unknown ? 'UNKNOWN' : a.failed ? 'FAILED' : 'NOT_SENT');
exports.deliveryStateOf = deliveryStateOf;
/** Only a guest nothing has ever happened to can be set aside. */
const neverAttempted = (a) => !a.attempted && !a.rsvp && !a.checkedIn;
exports.neverAttempted = neverAttempted;
async function loadActivity(eventId, invitees) {
    const eid = new mongoose_1.default.Types.ObjectId(String(eventId));
    const [invitations, checked, credentialed] = await Promise.all([
        Invitation_1.Invitation.find({ eventId: eid }).select('inviteeId status').lean(),
        CheckIn_1.CheckIn.distinct('inviteeId', { eventId: eid }),
        CredentialEvent_1.CredentialEvent.distinct('inviteeId', { eventId: eid })
    ]);
    const byInvitee = new Map();
    for (const row of invitations) {
        const k = String(row.inviteeId);
        byInvitee.set(k, [...(byInvitee.get(k) || []), row.status]);
    }
    const checkedIn = new Set(checked.map(String));
    const hasCredential = new Set(credentialed.map(String));
    const out = new Map();
    for (const inv of invitees) {
        const id = String(inv._id);
        const rows = byInvitee.get(id) || [];
        const sent = inv.invitationStatus === Invitee_1.InvitationStatus.SENT || rows.includes(Invitation_1.InvitationDeliveryStatus.SENT);
        const unknown = !sent && rows.includes(Invitation_1.InvitationDeliveryStatus.PENDING);
        const failed = !sent && !unknown && (inv.invitationStatus === Invitee_1.InvitationStatus.FAILED || rows.includes(Invitation_1.InvitationDeliveryStatus.FAILED));
        out.set(id, {
            sent, failed, unknown,
            attempted: sent || failed || unknown || rows.length > 0 || !!inv.qrTokenHash || hasCredential.has(id),
            rsvp: inv.rsvpStatus !== Invitee_1.RsvpStatus.PENDING,
            checkedIn: checkedIn.has(id)
        });
    }
    return out;
}
/** The authoritative lock state, from the server's records: a successful dispatch, an RSVP, or a check-in locks a list. */
function lockReasonsBySet(invitees, activity) {
    const out = new Map();
    for (const inv of invitees) {
        const a = activity.get(String(inv._id));
        if (!a || !(a.sent || a.rsvp || a.checkedIn))
            continue;
        const k = (0, exports.setKeyOf)(inv);
        const r = out.get(k) || { sent: 0, rsvp: 0, checkedIn: 0 };
        if (a.sent)
            r.sent++;
        if (a.rsvp)
            r.rsvp++;
        if (a.checkedIn)
            r.checkedIn++;
        out.set(k, r);
    }
    return out;
}
const lockedSetKeys = (invitees, activity) => new Set(lockReasonsBySet(invitees, activity).keys());
exports.lockedSetKeys = lockedSetKeys;
// Import and restore both read "who is on the list" and then write; running them one at a time per event stops a restore
// and an upload from creating the same person twice. Requests on this server queue in memory first; the shared lock then keeps
// other server instances out, so a second or a backup server is safe to run.
const chains = new Map();
function withEventLock(eventId, fn) {
    const prev = chains.get(eventId) || Promise.resolve();
    const run = prev.catch(() => undefined).then(() => (0, sharedLock_1.withSharedLock)(`event:${eventId}`, fn));
    const tail = run.catch(() => undefined);
    chains.set(eventId, tail);
    tail.then(() => { if (chains.get(eventId) === tail)
        chains.delete(eventId); });
    return run;
}
const SESSION_VIEW = 'session:';
/** A list's guests: the ones whose record it holds, and the ones it shares with an earlier list */
const listHolds = (list, guest) => (0, exports.setKeyOf)(guest) === String(list._id) || (list.memberIds || []).some((id) => String(id) === String(guest._id));
exports.listHolds = listHolds;
const listFilter = (list) => ({ $or: [{ inviteeSetId: list._id }, { _id: { $in: list.memberIds || [] } }] });
exports.listFilter = listFilter;
/** The event ran (it has ended or was closed). A cancelled event did not, so its lists stay. */
const eventIsOver = (event) => event.status !== Event_1.EventStatus.CANCELLED && (event.status === Event_1.EventStatus.COMPLETED || (0, eventLifecycle_1.eventHasEnded)(event));
const KEPT_UNTIL_OVER = 'Invitations were sent or tried for guests of this list, or one of them answered or checked in. It can be deleted after the event is over.';
/** Why a list cannot be deleted now; null when it can */
function deleteBlock(event, members, activity) {
    if (event.status === Event_1.EventStatus.CANCELLED)
        return 'This event is cancelled, so its lists are kept.';
    if (eventIsOver(event))
        return null;
    return members.some((m) => !(0, exports.neverAttempted)(activity.get(String(m._id)))) ? KEPT_UNTIL_OVER : null;
}
/** Which list an id names: an uploaded one, the guests added by hand, or a session that has no list of its own */
function parseListId(setId) {
    if (setId === exports.LEGACY_SET)
        return { kind: 'manual', id: '' };
    const session = setId.startsWith(SESSION_VIEW);
    const id = session ? setId.slice(SESSION_VIEW.length) : setId;
    if (!mongoose_1.default.Types.ObjectId.isValid(id))
        throw fail(400, 'Invalid list id');
    return { kind: session ? 'session' : 'list', id };
}
async function ownSession(eventId, sessionId) {
    const session = await Session_1.Session.findOne({ _id: sessionId, eventId: eventId });
    if (!session)
        throw fail(404, 'List not found');
    if ((0, sessionAccess_1.accessSessionIdFor)(session) !== String(session._id))
        throw fail(409, `"${session.name}" keeps the same invitees as another session; change that session's list instead.`, 'SHARED_LIST');
    return session;
}
const mobileKey = (m) => whatsapp_service_1.whatsappService.normalizePhoneNumber(m);
const fail = (statusCode, message, code) => Object.assign(new Error(message), { statusCode, code, message });
/** Owner organizer or admin only. System Users (and anyone else) are refused here as well as at the route. */
async function manageableEvent(actor, eventId) {
    if (!mongoose_1.default.Types.ObjectId.isValid(eventId))
        throw fail(400, 'Invalid event id');
    if (actor.role !== User_1.Role.ADMIN && actor.role !== User_1.Role.ORGANIZER)
        throw fail(403, 'Not permitted to manage invitee lists');
    const event = actor.role === User_1.Role.ADMIN ? await Event_1.Event.findById(eventId) : await Event_1.Event.findOne({ _id: eventId, organizerId: actor.userId });
    if (!event)
        throw fail(404, 'Event not found or inaccessible');
    return event;
}
const nameMap = async (ids) => {
    const valid = [...new Set(ids.filter(Boolean).map(String))].filter((i) => mongoose_1.default.Types.ObjectId.isValid(i));
    const users = valid.length ? await User_1.User.find({ _id: { $in: valid } }).select('fullName role').lean() : [];
    return new Map(users.map((u) => [String(u._id), { id: String(u._id), name: u.fullName, role: u.role }]));
};
const REASON_TEXT = { SUPERSEDED_BY_UPLOAD: 'Replaced by a newer upload', REMOVED_BY_ORGANIZER: 'Removed from the guest list' };
/**
 * What each uploaded list of an event is called: "<session>_set_1", "_set_2" ... counted per session in the order they were uploaded.
 * A list uploaded to the whole event is counted under its only session, or under "All sessions" when it has several. Deleted lists keep
 * their place, so the numbers of the others do not move. A list someone renamed shows the name they gave it.
 */
async function listNames(eventId) {
    const [sets, sessions] = await Promise.all([
        InviteeSet_1.InviteeSet.find({ eventId: eventId }).select('name renamed sessionId').sort({ createdAt: 1, _id: 1 }).lean(),
        Session_1.Session.find({ eventId: eventId }).select('name').sort({ 'schedule.start': 1 }).lean()
    ]);
    const sessionName = new Map(sessions.map((s) => [String(s._id), s.name]));
    const only = sessions.length === 1 ? String(sessions[0]._id) : '';
    const counted = new Map();
    const names = new Map();
    for (const set of sets) {
        const own = set.sessionId && sessionName.has(String(set.sessionId)) ? String(set.sessionId) : only;
        const n = (counted.get(own) ?? 0) + 1;
        counted.set(own, n);
        names.set(String(set._id), set.renamed ? set.name : `${sessionName.get(own) ?? 'All sessions'}_set_${n}`);
    }
    return names;
}
/** A list for guests whose record was held by a list that no longer has them, filed under a session they still attend. */
async function keepInNewList(eid, sessionId, group, actor) {
    const home = await InviteeSet_1.InviteeSet.create({
        eventId: eid, sessionId: sessionId ? new mongoose_1.default.Types.ObjectId(sessionId) : null, name: 'Guest list', mode: 'APPEND',
        createdBy: mongoose_1.default.Types.ObjectId.isValid(actor.userId) ? new mongoose_1.default.Types.ObjectId(actor.userId) : undefined, createdByRole: actor.role,
        importedCount: group.length
    });
    await Invitee_1.Invitee.updateMany({ _id: { $in: group.map((g) => g._id) } }, { $set: { inviteeSetId: home._id } });
}
exports.inviteeSetService = {
    async list(actor, eventId) {
        const event = await manageableEvent(actor, eventId);
        const eid = new mongoose_1.default.Types.ObjectId(eventId);
        const [invitees, sets] = await Promise.all([
            Invitee_1.Invitee.find({ eventId: eid }).select('inviteeSetId invitationStatus rsvpStatus qrTokenHash createdAt sessionAccess').lean(),
            InviteeSet_1.InviteeSet.find({ eventId: eid }).sort({ createdAt: 1 }).lean()
        ]);
        const allSets = sets;
        const removedSets = allSets.filter((s) => s.removedAt);
        // lists the organizer deleted stay as history only; they are not active lists
        sets.splice(0, sets.length, ...allSets.filter((s) => !s.removedAt));
        const activity = await loadActivity(eid, invitees);
        // every list a guest is in: the one holding their record, and the ones sharing them
        const sharedIn = new Map();
        for (const s of sets)
            for (const id of s.memberIds || [])
                sharedIn.set(String(id), [...(sharedIn.get(String(id)) || []), String(s._id)]);
        const keysOf = (inv) => [...new Set([(0, exports.setKeyOf)(inv), ...(sharedIn.get(String(inv._id)) || [])])];
        // when invitations from each list went out: the first and the latest successful hand-off
        const setsOf = new Map(invitees.map((i) => [String(i._id), keysOf(i)]));
        const sentRows = await Invitation_1.Invitation.find({ eventId: eid, status: Invitation_1.InvitationDeliveryStatus.SENT }).select('inviteeId sentAt createdAt').lean();
        const sentSpan = new Map();
        for (const row of sentRows) {
            const at = row.sentAt || row.createdAt;
            if (!at)
                continue;
            for (const k of setsOf.get(String(row.inviteeId)) || []) {
                const cur = sentSpan.get(k);
                sentSpan.set(k, cur ? { first: at < cur.first ? at : cur.first, last: at > cur.last ? at : cur.last } : { first: at, last: at });
            }
        }
        const aside = await Invitee_1.Invitee.aggregate([{ $match: { eventId: eid, archivedAt: { $ne: null } } }, { $group: { _id: { $ifNull: ['$inviteeSetId', exports.LEGACY_SET] }, n: { $sum: 1 } } }]).option({ includeArchived: true });
        const asideBySet = new Map(aside.map((r) => [String(r._id), r.n]));
        const rows = new Map();
        // a list uploaded to one session counts the guests who can still attend it (a guest removed from that session is no longer in it)
        const sessionsOfEvent = await Session_1.Session.find({ eventId: eid }).lean();
        const boundTo = new Map(sets.filter((s) => s.sessionId).map((s) => [String(s._id), sessionsOfEvent.find((x) => String(x._id) === String(s.sessionId))]));
        const membersByKey = new Map();
        for (const inv of invitees) {
            for (const k of keysOf(inv)) {
                const bound = boundTo.get(k);
                if (bound && !(0, sessionAccess_1.inviteeAllowedInSession)(inv, bound))
                    continue;
                const r = rows.get(k) || { total: 0, sent: 0, notSent: 0, failed: 0, unknown: 0, rsvp: 0, checkedIn: 0 };
                const a = activity.get(String(inv._id));
                r.total++;
                const state = (0, exports.deliveryStateOf)(a);
                if (state === 'SENT')
                    r.sent++;
                else if (state === 'UNKNOWN')
                    r.unknown++;
                else if (state === 'FAILED')
                    r.failed++;
                else
                    r.notSent++;
                if (a.rsvp)
                    r.rsvp++;
                if (a.checkedIn)
                    r.checkedIn++;
                rows.set(k, r);
                membersByKey.set(k, [...(membersByKey.get(k) || []), inv]);
            }
        }
        const people = await nameMap(sets.map((s) => s.createdBy));
        const shown = await listNames(eid);
        const shape = (id, base) => {
            const r = rows.get(id) || { total: 0, sent: 0, notSent: 0, failed: 0, unknown: 0, rsvp: 0, checkedIn: 0 };
            const locked = r.sent + r.rsvp + r.checkedIn > 0;
            const why = locked ? { sent: r.sent, rsvp: r.rsvp, checkedIn: r.checkedIn } : null;
            const blocked = deleteBlock(event, membersByKey.get(id) || [], activity);
            return {
                id, ...base, ...r, deletable: blocked === null, deleteBlockedReason: blocked, unsent: r.notSent, setAside: asideBySet.get(id) || 0, locked,
                // why the list is in this state (empty when Open)
                lockReasons: why ? { sentGuests: why.sent, answeredRsvp: why.rsvp, checkedIn: why.checkedIn } : null,
                // guests a Replace could still set aside: never attempted, and only in an Open list
                replaceableGuests: locked ? 0 : r.notSent,
                firstSentAt: sentSpan.get(id)?.first ?? null,
                lastSentAt: sentSpan.get(id)?.last ?? null
            };
        };
        const out = sets.map((s) => shape(String(s._id), {
            name: shown.get(String(s._id)) ?? s.name, fileName: s.name, source: 'EXCEL', mode: s.mode, sessionId: boundTo.get(String(s._id)) ? String(s.sessionId) : null, createdAt: s.createdAt,
            uploadedBy: s.createdBy ? people.get(String(s.createdBy)) || null : null, importedCount: s.importedCount ?? null
        }));
        // guests added by hand have no file: show when the first of them was added
        const legacyTimes = invitees.filter((i) => (0, exports.setKeyOf)(i) === exports.LEGACY_SET && i.createdAt).map((i) => new Date(i.createdAt).getTime());
        const legacyAddedAt = legacyTimes.length ? new Date(Math.min(...legacyTimes)) : null;
        // set-aside guests are shown under Set-aside guests, not as a list: a list with nobody left in it is not displayed
        if (rows.has(exports.LEGACY_SET)) {
            out.unshift(shape(exports.LEGACY_SET, { name: 'Manual', source: 'MANUAL', mode: 'APPEND', sessionId: null, createdAt: legacyAddedAt, uploadedBy: null, importedCount: null }));
        }
        const archivedCount = [...asideBySet.values()].reduce((a, b) => a + b, 0);
        // A session whose guests come from other sessions' lists (it has no upload of its own) is shown as a list too, so every session has its
        // dataset: "Activity & Fun" holding the guests of Lunch and Dinner. Only when the event keeps a list per session.
        const sessionLists = [];
        if (sets.some((x) => x.sessionId)) {
            const sessions = await Session_1.Session.find({ eventId: eid }).sort({ 'schedule.start': 1 });
            const own = new Set(sets.filter((x) => x.sessionId).map((x) => String(x.sessionId)));
            for (const sess of sessions) {
                if (own.has(String(sess._id)))
                    continue;
                const allowed = invitees.filter((i) => (0, sessionAccess_1.inviteeAllowedInSession)(i, sess));
                if (allowed.length === 0)
                    continue;
                const r = { total: 0, sent: 0, notSent: 0, failed: 0, unknown: 0, rsvp: 0, checkedIn: 0 };
                for (const { _id } of allowed) {
                    const a = activity.get(String(_id));
                    if (!a)
                        continue;
                    r.total++;
                    const state = (0, exports.deliveryStateOf)(a);
                    if (state === 'SENT')
                        r.sent++;
                    else if (state === 'UNKNOWN')
                        r.unknown++;
                    else if (state === 'FAILED')
                        r.failed++;
                    else
                        r.notSent++;
                    if (a.rsvp)
                        r.rsvp++;
                    if (a.checkedIn)
                        r.checkedIn++;
                }
                // a session that shares another's guests is changed through that session
                const shared = (0, sessionAccess_1.accessSessionIdFor)(sess) !== String(sess._id);
                const blocked = shared ? 'This session keeps the same invitees as another session; change that session\'s list instead.' : deleteBlock(event, allowed, activity);
                sessionLists.push({ id: `session:${sess._id}`, name: sess.name, source: 'SESSION', mode: 'APPEND', sessionId: String(sess._id), createdAt: null, uploadedBy: null, importedCount: null, ...r, unsent: r.notSent, setAside: 0, locked: false, lockReasons: null, replaceableGuests: 0, firstSentAt: null, lastSentAt: null, shared, deletable: blocked === null, deleteBlockedReason: blocked });
            }
        }
        const removedBy = await nameMap(removedSets.map((s) => s.removedBy));
        const removedLists = removedSets.map((s) => ({
            id: String(s._id), name: shown.get(String(s._id)) ?? s.name, fileName: s.name, source: 'EXCEL', createdAt: s.createdAt, importedCount: s.importedCount ?? null, removedAt: s.removedAt,
            uploadedBy: s.createdBy ? people.get(String(s.createdBy)) || null : null, removedBy: s.removedBy ? removedBy.get(String(s.removedBy)) || null : null,
            setAside: asideBySet.get(String(s._id)) || 0
        }));
        return { sets: out, sessionLists, removedLists, archivedCount, totalGuests: invitees.length, hasSent: out.some((s) => s.locked) };
    },
    /**
     * Removes every invitee list of an event that has not been used yet. Used when the organizer changes which guest details go on
     * the card ("Additional Information") after downloading the Excel sample: the lists were filled in for the old columns.
     * Refused once anything has happened to the event's guests (an invitation attempt, an access pass, an answer or a check-in),
     * because removing them would erase history; refused for a closed or cancelled event.
     */
    async clearUnused(actor, eventId) {
        const event = await manageableEvent(actor, eventId);
        if (event.status === Event_1.EventStatus.COMPLETED || event.status === Event_1.EventStatus.CANCELLED || (0, eventLifecycle_1.eventHasEnded)(event))
            throw fail(409, 'This event is over or closed, so its invitee lists cannot be changed.', 'EVENT_CLOSED');
        const eid = new mongoose_1.default.Types.ObjectId(eventId);
        // What really happened to guests counts: an invitation attempt (delivered, failed, or begun and never confirmed, which may still have reached the guest),
        // a check-in, an answer, or a printed card. A pass that was only made (never put in an invitation or on a printed card) reached nobody, so it
        // does not block, and the reason is said when something does.
        const [attempt, checkIn, answered, printed] = await Promise.all([
            Invitation_1.Invitation.findOne({ eventId: eid }).select('status').lean(),
            CheckIn_1.CheckIn.exists({ eventId: eid }),
            Invitee_1.Invitee.exists({ eventId: eid, rsvpStatus: { $ne: Invitee_1.RsvpStatus.PENDING } }).setOptions({ includeArchived: true }),
            Invitee_1.Invitee.exists({ eventId: eid, cardDownloadedAt: { $ne: null } }).setOptions({ includeArchived: true })
        ]);
        if (attempt || checkIn || answered || printed) {
            const why = attempt ? (attempt.status === Invitation_1.InvitationDeliveryStatus.PENDING ? 'a send was started and never confirmed' : 'an invitation was sent or tried') : printed ? 'cards were downloaded' : checkIn ? 'a guest checked in' : 'a guest answered';
            throw fail(409, `Guests may already have been contacted for this event (${why}), so its invitee lists cannot be deleted.`, 'HAS_HISTORY');
        }
        // passes made for guests who were never contacted go with those guests
        await CredentialEvent_1.CredentialEvent.deleteMany({ eventId: eid });
        const invitees = await Invitee_1.Invitee.deleteMany({ eventId: eid }).setOptions({ includeArchived: true });
        const lists = await InviteeSet_1.InviteeSet.deleteMany({ eventId: eid });
        return { deletedInvitees: invitees.deletedCount || 0, deletedLists: lists.deletedCount || 0 };
    },
    /**
     * Deletes a list: its guests leave THIS list and, for a session's list, only that session. A guest who is also in another list, or who can
     * attend another session, stays; one who has nothing else left is removed from the event. Before the event is over a list is kept once any
     * of its guests was contacted, answered or checked in; afterwards it can be deleted, and such guests are set aside, never erased.
     * `setId` is an uploaded list, `legacy` (guests added by hand) or `session:<id>` (a session without a list of its own).
     */
    async removeList(actor, eventId, setId) {
        const event = await manageableEvent(actor, eventId);
        const target = parseListId(setId);
        return withEventLock(eventId, async () => {
            const eid = new mongoose_1.default.Types.ObjectId(eventId);
            let [sessions, lists, guests] = await Promise.all([
                Session_1.Session.find({ eventId: eid }).sort({ 'schedule.start': 1 }),
                InviteeSet_1.InviteeSet.find({ eventId: eid, removedAt: null }).sort({ createdAt: 1 }),
                Invitee_1.Invitee.find({ eventId: eid })
            ]);
            const list = target.kind === 'list' ? lists.find((l) => String(l._id) === target.id) : null;
            if (target.kind === 'list' && !list)
                throw fail(404, 'List not found');
            const view = target.kind === 'session' ? await ownSession(eid, target.id) : null;
            // (a list whose session has since been deleted belongs to no session: guests who attend any session are kept)
            const session = view ?? (list?.sessionId ? sessions.find((s) => String(s._id) === String(list.sessionId)) : null) ?? null;
            const sessionId = session ? String(session._id) : null;
            let affected = guests.filter((g) => (list ? (0, exports.listHolds)(list, g) : view ? (0, sessionAccess_1.inviteeAllowedInSession)(g, view) : !g.inviteeSetId));
            if (!list && affected.length === 0)
                throw fail(404, 'List not found');
            const shown = session ? affected.filter((g) => (0, sessionAccess_1.inviteeAllowedInSession)(g, session)) : affected;
            const activity = await loadActivity(eid, affected);
            const blocked = deleteBlock(event, shown, activity);
            if (blocked)
                throw fail(409, blocked, 'SET_LOCKED');
            // sessions that keep the same invitees as this one hold on to them: only the chosen session's list is being deleted
            if (session) {
                await (0, sessionSharing_1.stopSharingList)(eid, session, sessions);
                [sessions, guests] = await Promise.all([Session_1.Session.find({ eventId: eid }).sort({ 'schedule.start': 1 }), Invitee_1.Invitee.find({ eventId: eid })]);
                const ids = new Set(affected.map((g) => String(g._id)));
                affected = guests.filter((g) => ids.has(String(g._id)));
            }
            const sessionGone = !!list?.sessionId && !session;
            const actorId = mongoose_1.default.Types.ObjectId.isValid(actor.userId) ? new mongoose_1.default.Types.ObjectId(actor.userId) : null;
            const ownIds = sessions.filter((s) => (0, sessionAccess_1.accessSessionIdFor)(s) === String(s._id)).map((s) => String(s._id));
            const erase = [], setAsideIds = [];
            // guests who stay but whose record this list held, and who are in no other list: they get a list for a session they still attend
            const homeless = new Map();
            let removedFromSession = 0;
            for (const g of affected) {
                const others = lists.filter((l) => String(l._id) !== String(list?._id) && (0, exports.listHolds)(l, g));
                const rules = g.sessionAccess.map((a) => ({ sessionId: String(a.sessionId), allowed: a.allowed }));
                let next = null;
                let gone = false;
                if (sessionId) {
                    // another list of this same session still puts them there
                    const covered = !view && others.some((o) => String(o.sessionId) === sessionId);
                    if (!covered && (0, sessionAccess_1.inviteeAllowedInSession)(g, session)) {
                        // no written rules means "every session": write them out, without this one
                        const written = rules.length ? rules : ownIds.map((id) => ({ sessionId: id, allowed: true }));
                        next = [...written.filter((a) => a.sessionId !== sessionId), { sessionId, allowed: false }];
                        gone = !next.some((a) => a.allowed);
                        removedFromSession++;
                    }
                }
                else if (sessionGone && sessions.some((x) => (0, sessionAccess_1.inviteeAllowedInSession)(g, x))) {
                    // the session this list was for no longer exists: their place in other sessions is not part of it
                }
                else if (others.length === 0) {
                    gone = true;
                }
                else if (others.every((o) => o.sessionId)) {
                    // what is left is the sessions their other lists put them in
                    next = [...new Set(others.map((o) => String(o.sessionId)))].map((id) => ({ sessionId: id, allowed: true }));
                }
                if (gone) {
                    ((0, exports.neverAttempted)(activity.get(String(g._id))) ? erase : setAsideIds).push(g._id);
                    continue;
                }
                const changes = {};
                if (next)
                    changes.sessionAccess = next.map((a) => ({ sessionId: new mongoose_1.default.Types.ObjectId(a.sessionId), allowed: a.allowed }));
                const heldHere = list ? String(g.inviteeSetId) === String(list._id) : target.kind === 'manual';
                if (heldHere) {
                    if (others[0]) {
                        changes.inviteeSetId = others[0]._id;
                        await InviteeSet_1.InviteeSet.updateOne({ _id: others[0]._id }, { $pull: { memberIds: g._id } });
                    }
                    else {
                        const stillIn = (next ?? rules).find((a) => a.allowed)?.sessionId ?? ownIds.find((id) => id !== sessionId) ?? '';
                        homeless.set(stillIn, [...(homeless.get(stillIn) || []), g]);
                    }
                }
                if (Object.keys(changes).length)
                    await Invitee_1.Invitee.updateOne({ _id: g._id }, { $set: changes });
            }
            for (const [stillIn, group] of homeless)
                await keepInNewList(eid, stillIn, group, actor);
            if (erase.length) {
                await Invitee_1.Invitee.deleteMany({ _id: { $in: erase } });
                await InviteeSet_1.InviteeSet.updateMany({ eventId: eid }, { $pull: { memberIds: { $in: erase } } });
            }
            if (setAsideIds.length) {
                await Invitee_1.Invitee.updateMany({ _id: { $in: setAsideIds } }, { $set: { archivedAt: new Date(), archivedReason: 'REMOVED_BY_ORGANIZER', archivedBy: actorId, archivedByRole: actor.role } });
            }
            const removedAt = new Date();
            let name = view ? view.name : 'Manual';
            if (list) {
                name = (await listNames(eid)).get(String(list._id)) ?? list.name;
                await InviteeSet_1.InviteeSet.updateOne({ _id: list._id }, { $set: { removedAt, removedBy: actorId, memberIds: [] } });
            }
            // another list whose own guests have all just gone is closed too
            const gone = new Set([...erase, ...setAsideIds].map(String));
            for (const ownerId of new Set(affected.filter((g) => gone.has(String(g._id)) && g.inviteeSetId && String(g.inviteeSetId) !== String(list?._id)).map((g) => String(g.inviteeSetId)))) {
                await exports.inviteeSetService.afterGuestRemoved(ownerId, actor.userId);
            }
            const guestsRemoved = erase.length + setAsideIds.length;
            return { id: list ? String(list._id) : setId, name, removedAt, guestsRemoved, guestsKept: affected.length - guestsRemoved, removedFromSession, session: session?.name ?? null };
        });
    },
    /**
     * Keeps the uploaded lists true after guests are deleted. The list's own "added by this upload" count goes down with each guest
     * removed, and a list with no guests left is taken out of Uploaded lists (and the preview) right away: when nothing was ever
     * sent from it, it leaves no trace; when guests were set aside (they had been invited) it stays only as history under Deleted lists.
     */
    async afterGuestRemoved(inviteeSetId, actorId) {
        if (!inviteeSetId || !mongoose_1.default.Types.ObjectId.isValid(String(inviteeSetId)))
            return;
        const list = await InviteeSet_1.InviteeSet.findOne({ _id: inviteeSetId, removedAt: null });
        if (!list)
            return;
        if (typeof list.importedCount === 'number' && list.importedCount > 0)
            list.importedCount -= 1;
        const active = await Invitee_1.Invitee.countDocuments({ eventId: list.eventId, ...(0, exports.listFilter)(list) });
        if (active > 0) {
            await list.save();
            return;
        }
        const kept = await Invitee_1.Invitee.countDocuments({ eventId: list.eventId, inviteeSetId: list._id }).setOptions({ includeArchived: true });
        if (kept === 0) {
            await InviteeSet_1.InviteeSet.deleteOne({ _id: list._id });
            return;
        }
        list.removedAt = new Date();
        list.removedBy = actorId && mongoose_1.default.Types.ObjectId.isValid(actorId) ? new mongoose_1.default.Types.ObjectId(actorId) : null;
        await list.save();
    },
    /**
     * Takes guests who have just been removed from one session out of that session's lists, so uploading them again starts afresh
     * instead of bringing them back into the old list. A list left with nobody in it is closed.
     */
    async leaveSessionLists(actor, eventId, sessionId, inviteeIds) {
        const eid = new mongoose_1.default.Types.ObjectId(eventId);
        const lists = await InviteeSet_1.InviteeSet.find({ eventId: eid, removedAt: null }).sort({ createdAt: 1, _id: 1 }).lean();
        const left = lists.filter((l) => String(l.sessionId || '') === sessionId);
        if (!left.length)
            return;
        const leftIds = new Set(left.map((l) => String(l._id)));
        await InviteeSet_1.InviteeSet.updateMany({ _id: { $in: left.map((l) => l._id) } }, { $pull: { memberIds: { $in: inviteeIds.map((id) => new mongoose_1.default.Types.ObjectId(id)) } } });
        // guests whose record one of those lists holds move to another list they are in, or to a new one for a session they still attend
        const held = await Invitee_1.Invitee.find({ _id: { $in: inviteeIds }, eventId: eid, inviteeSetId: { $in: left.map((l) => l._id) } });
        const sessions = await Session_1.Session.find({ eventId: eid }).sort({ 'schedule.start': 1 });
        const homeless = new Map();
        for (const g of held) {
            const other = lists.find((l) => !leftIds.has(String(l._id)) && (0, exports.listHolds)(l, g));
            if (other) {
                await Invitee_1.Invitee.updateOne({ _id: g._id }, { $set: { inviteeSetId: other._id } });
                await InviteeSet_1.InviteeSet.updateOne({ _id: other._id }, { $pull: { memberIds: g._id } });
            }
            else {
                const stillIn = sessions.find((s) => String(s._id) !== sessionId && (0, sessionAccess_1.inviteeAllowedInSession)(g, s));
                const key = stillIn ? (0, sessionAccess_1.accessSessionIdFor)(stillIn) : '';
                homeless.set(key, [...(homeless.get(key) || []), g]);
            }
        }
        for (const [stillIn, group] of homeless)
            await keepInNewList(eid, stillIn, group, actor);
        for (const list of left) {
            const now = await InviteeSet_1.InviteeSet.findById(list._id).lean();
            if (now && (await Invitee_1.Invitee.countDocuments({ eventId: eid, ...(0, exports.listFilter)(now) })) === 0)
                await exports.inviteeSetService.afterGuestRemoved(list._id, actor.userId);
        }
    },
    /** Renames any list. Guests added by hand, or a session without a list of its own, become a list of their own with that name. */
    async renameList(actor, eventId, setId, name) {
        const event = await manageableEvent(actor, eventId);
        if (event.status === Event_1.EventStatus.CANCELLED)
            throw fail(409, 'This event is cancelled, so its invitee lists cannot be changed.', 'EVENT_CLOSED');
        const clean = String(name ?? '').trim().slice(0, 200);
        if (!clean)
            throw fail(400, 'Give the list a name.');
        const target = parseListId(setId);
        return withEventLock(eventId, async () => {
            if (target.kind === 'list') {
                const list = await InviteeSet_1.InviteeSet.findOne({ _id: target.id, eventId, removedAt: null });
                if (!list)
                    throw fail(404, 'List not found');
                list.name = clean;
                list.renamed = true;
                await list.save();
                return { id: String(list._id), name: list.name };
            }
            const view = target.kind === 'session' ? await ownSession(eventId, target.id) : null;
            const guests = await Invitee_1.Invitee.find({ eventId, ...(view ? (0, sessionAccess_1.inviteesAllowedFilter)(view) : { inviteeSetId: null }) }).select('_id');
            if (guests.length === 0)
                throw fail(404, 'List not found');
            const ids = guests.map((g) => g._id);
            const list = await InviteeSet_1.InviteeSet.create({
                eventId: new mongoose_1.default.Types.ObjectId(eventId), sessionId: view ? view._id : null, name: clean, renamed: true, mode: 'APPEND',
                createdBy: mongoose_1.default.Types.ObjectId.isValid(actor.userId) ? new mongoose_1.default.Types.ObjectId(actor.userId) : undefined, createdByRole: actor.role,
                importedCount: ids.length, memberIds: view ? ids : []
            });
            if (!view)
                await Invitee_1.Invitee.updateMany({ _id: { $in: ids } }, { $set: { inviteeSetId: list._id } });
            return { id: String(list._id), name: clean };
        });
    },
    /** The guests currently in one list, with each guest's delivery state. No tokens, no credentials. */
    async members(actor, eventId, setId, page = 1, limit = 50, q = '') {
        await manageableEvent(actor, eventId);
        const sessionView = setId.startsWith('session:') ? setId.slice(8) : null;
        if (!sessionView && setId !== exports.LEGACY_SET && setId !== exports.ALL_SETS && !mongoose_1.default.Types.ObjectId.isValid(setId))
            throw fail(400, 'Invalid list id');
        if (sessionView && !mongoose_1.default.Types.ObjectId.isValid(sessionView))
            throw fail(400, 'Invalid list id');
        const eid = new mongoose_1.default.Types.ObjectId(eventId);
        const filter = { eventId: eid };
        if (sessionView) {
            // a session's guests (whichever uploaded list each came from)
            const sess = await Session_1.Session.findOne({ _id: sessionView, eventId: eid });
            if (!sess)
                throw fail(404, 'List not found');
            Object.assign(filter, (0, sessionAccess_1.inviteesAllowedFilter)(sess));
        }
        else if (setId !== exports.ALL_SETS) {
            const own = setId === exports.LEGACY_SET ? null : await InviteeSet_1.InviteeSet.findOne({ _id: setId, eventId: eid }).select('sessionId memberIds').lean();
            const bound = own?.sessionId ? await Session_1.Session.findOne({ _id: own.sessionId, eventId: eid }) : null;
            if (own)
                filter.$and = [(0, exports.listFilter)(own), ...(bound ? [(0, sessionAccess_1.inviteesAllowedFilter)(bound)] : [])];
            else
                filter.inviteeSetId = setId === exports.LEGACY_SET ? null : new mongoose_1.default.Types.ObjectId(setId);
        }
        const term = q.trim().slice(0, 100);
        if (term) {
            const rx = new RegExp(term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
            filter.$or = [{ name: rx }, { email: rx }, { mobile: rx }, { companyName: rx }, { company: rx }];
        }
        const lim = Math.min(Math.max(limit, 1), 100);
        const [guests, total] = await Promise.all([
            Invitee_1.Invitee.find(filter).select('name email mobile companyName company guestCount invitationStatus rsvpStatus qrTokenHash inviteeSetId sessionAccess').sort({ name: 1 }).skip((Math.max(page, 1) - 1) * lim).limit(lim).lean(),
            Invitee_1.Invitee.countDocuments(filter)
        ]);
        const activity = await loadActivity(eid, guests);
        // the sessions each guest can enter (every session when the guest has no restriction)
        const eventSessions = await Session_1.Session.find({ eventId: eid }).sort({ 'schedule.start': 1 });
        const sessionNamesOf = (g) => eventSessions.filter((sess) => (0, sessionAccess_1.inviteeAllowedInSession)(g, sess)).map((sess) => sess.name);
        // The "Invitee Dataset" column. One guest can be in several lists (one list per session they were uploaded to), so the answer depends
        // on what is being looked at: one list names itself; a session names that session's lists; "all" names every list the guest is in.
        // Guests added by hand, in no list, are shown as "Manual".
        const lists = await InviteeSet_1.InviteeSet.find({ eventId: eid, removedAt: null }).select('_id sessionId memberIds').sort({ createdAt: 1, _id: 1 }).lean();
        const listName = lists.length || guests.some((g) => g.inviteeSetId) ? await listNames(eid) : new Map();
        const viewedList = lists.find((l) => String(l._id) === setId);
        const datasetOf = (g) => {
            if (viewedList)
                return listName.get(String(viewedList._id)) || 'Removed list';
            const holding = lists.filter((l) => (0, exports.listHolds)(l, g));
            const ofSession = sessionView ? holding.filter((l) => String(l.sessionId || '') === sessionView) : [];
            const named = (ofSession.length ? ofSession : holding).map((l) => listName.get(String(l._id))).filter(Boolean);
            if (named.length)
                return named.join(', ');
            return g.inviteeSetId ? listName.get(String(g.inviteeSetId)) || 'Removed list' : 'Manual';
        };
        return {
            total, page, limit: lim,
            members: guests.map((g) => {
                const a = activity.get(String(g._id));
                return { id: String(g._id), name: g.name, email: g.email || null, mobile: g.mobile || null, company: g.companyName || g.company || null, guestCount: (0, guestCount_1.guestLimit)(g), delivery: (0, exports.deliveryStateOf)(a), rsvpStatus: g.rsvpStatus, checkedIn: a.checkedIn, setId: (0, exports.setKeyOf)(g), setName: datasetOf(g), sessions: sessionNamesOf(g), sessionCount: eventSessions.length };
            })
        };
    },
    /** Set-aside guests of one event, apart from the active list. Owner organizer and admin only. */
    async setAside(actor, eventId, opts = {}) {
        const event = await manageableEvent(actor, eventId);
        const eid = new mongoose_1.default.Types.ObjectId(eventId);
        const filter = { eventId: eid, archivedAt: { $ne: null } };
        if (opts.q?.trim()) {
            const rx = new RegExp(opts.q.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
            filter.$or = [{ name: rx }, { email: rx }, { mobile: rx }];
        }
        const page = Math.max(opts.page || 1, 1), limit = Math.min(Math.max(opts.limit || 50, 1), 100);
        const [guests, total] = await Promise.all([
            Invitee_1.Invitee.find(filter).setOptions({ includeArchived: true }).select('name email mobile inviteeSetId archivedAt archivedReason supersededBySetId archivedBy archivedByRole').sort({ archivedAt: -1 }).skip((page - 1) * limit).limit(limit).lean(),
            Invitee_1.Invitee.countDocuments(filter).setOptions({ includeArchived: true })
        ]);
        const setName = guests.some((g) => g.inviteeSetId || g.supersededBySetId) ? await listNames(eid) : new Map();
        const people = await nameMap(guests.map((g) => g.archivedBy));
        return {
            restorable: restoreBlock(event) === null,
            notRestorableReason: restoreBlock(event),
            total, page, limit,
            guests: guests.map((g) => ({
                id: String(g._id), name: g.name, email: g.email || null, mobile: g.mobile || null,
                fromSet: { id: g.inviteeSetId ? String(g.inviteeSetId) : exports.LEGACY_SET, name: g.inviteeSetId ? setName.get(String(g.inviteeSetId)) || 'Removed list' : 'Manual' },
                setAsideAt: g.archivedAt, reason: g.archivedReason || null, reasonText: g.archivedReason ? REASON_TEXT[g.archivedReason] || g.archivedReason : null,
                replacedBy: g.supersededBySetId ? { id: String(g.supersededBySetId), name: setName.get(String(g.supersededBySetId)) || 'Removed list' } : null,
                setAsideBy: g.archivedBy ? people.get(String(g.archivedBy)) || null : null
            }))
        };
    },
    /**
     * Brings set-aside guests back as the SAME records (same _id and list), Not Sent, with no invitation and no pass.
     * Each guest is checked on its own against the active list (normalised email / phone, never the name) and the outcome is
     * reported per guest. Safe to repeat: a guest that is already active is reported as such and changed no further.
     */
    async restore(actor, eventId, inviteeIds) {
        const event = await manageableEvent(actor, eventId);
        const blocked = restoreBlock(event);
        if (blocked)
            throw fail(409, blocked, 'EVENT_NOT_ACTIVE');
        const ids = [...new Set(inviteeIds.map(String))];
        if (ids.length === 0 || ids.length > 200 || ids.some((i) => !mongoose_1.default.Types.ObjectId.isValid(i)))
            throw fail(400, 'Choose between 1 and 200 valid guests');
        return withEventLock(eventId, async () => {
            const eid = new mongoose_1.default.Types.ObjectId(eventId);
            const active = await Invitee_1.Invitee.find({ eventId: eid }).select('name email mobile').lean();
            const byEmail = new Map(), byMobile = new Map();
            const index = (g) => { if (g.email)
                byEmail.set(g.email.toLowerCase(), g); const m = mobileKey(g.mobile); if (m)
                byMobile.set(m, g); };
            active.forEach(index);
            const results = [];
            const auditBase = { actorId: actor.userId, actorRole: actor.role, eventId, organizerId: event.organizerId, entityType: 'Invitee' };
            for (const id of ids) {
                const g = await Invitee_1.Invitee.findOne({ _id: id, eventId: eid }).setOptions({ includeArchived: true });
                if (!g) {
                    results.push({ id, status: 'NOT_FOUND' });
                    continue;
                }
                if (!g.archivedAt) {
                    results.push({ id, status: 'ALREADY_ACTIVE' });
                    continue;
                }
                const emailHit = g.email ? byEmail.get(String(g.email).toLowerCase()) : undefined;
                const mobileHit = mobileKey(g.mobile) ? byMobile.get(mobileKey(g.mobile)) : undefined;
                const hit = emailHit || mobileHit;
                if (hit) {
                    const conflictsWith = { id: String(hit._id), name: hit.name, matchedOn: (emailHit ? 'email' : 'mobile') };
                    results.push({ id, status: 'DUPLICATE_ACTIVE', conflictsWith });
                    await auditLog_service_1.auditLogService.record({ ...auditBase, action: 'INVITEE_RESTORE_CONFLICT', entityId: id, status: 'FAILED', description: 'Restoration refused: an active guest has the same email or mobile', metadata: { reason: 'DUPLICATE_ACTIVE', matchedOn: conflictsWith.matchedOn, conflictingInviteeId: conflictsWith.id } });
                    continue;
                }
                const snapshot = { archivedAt: g.archivedAt, reason: g.archivedReason, supersededBySetId: g.supersededBySetId || null, archivedBy: g.archivedBy || null, archivedByRole: g.archivedByRole || null };
                const now = new Date();
                let done;
                try {
                    done = await Invitee_1.Invitee.updateOne({ _id: g._id, archivedAt: { $ne: null } }, {
                        $set: { archivedAt: null, supersededBySetId: null, archivedBy: null, archivedByRole: null, restoredAt: now, restoredBy: actor.userId },
                        $unset: { archivedReason: '' },
                        $push: { setAsideHistory: { ...snapshot, restoredAt: now, restoredBy: new mongoose_1.default.Types.ObjectId(actor.userId) } }
                    });
                }
                catch (e) {
                    // The database's unique indexes (one active guest per event email / phone) refused it: someone else holds that
                    // email or number right now, whichever instance put them there. The archived record is untouched.
                    if (e?.code !== 11000)
                        throw e;
                    const rival = (await Invitee_1.Invitee.find({ eventId: eid, _id: { $ne: g._id }, $or: [...(g.email ? [{ email: String(g.email).toLowerCase() }] : []), ...(g.mobile ? [{ mobileKey: mobileKey(g.mobile) }] : [])] }).limit(1).lean())[0];
                    const conflictsWith = { id: String(rival?._id || ''), name: rival?.name || 'another guest', matchedOn: (g.email && rival?.email === String(g.email).toLowerCase() ? 'email' : 'mobile') };
                    results.push({ id, status: 'DUPLICATE_ACTIVE', conflictsWith });
                    await auditLog_service_1.auditLogService.record({ ...auditBase, action: 'INVITEE_RESTORE_CONFLICT', entityId: id, status: 'FAILED', description: 'Restoration refused by the database: an active guest has the same email or mobile', metadata: { reason: 'DUPLICATE_ACTIVE', matchedOn: conflictsWith.matchedOn, conflictingInviteeId: conflictsWith.id, enforcedBy: 'database' } });
                    continue;
                }
                if (done.modifiedCount !== 1) {
                    results.push({ id, status: 'ALREADY_ACTIVE' });
                    continue;
                }
                index(g);
                results.push({ id, status: 'RESTORED' });
                // the guest is back in their list: it counts again, and a list that had left Uploaded lists returns with them
                if (g.inviteeSetId)
                    await InviteeSet_1.InviteeSet.updateOne({ _id: g.inviteeSetId }, { $inc: { importedCount: 1 }, $set: { removedAt: null, removedBy: null } });
                await auditLog_service_1.auditLogService.record({ ...auditBase, action: 'INVITEE_RESTORED', entityId: id, description: 'Set-aside guest restored to the active list as Not Sent', metadata: { setId: g.inviteeSetId ? String(g.inviteeSetId) : exports.LEGACY_SET, wasSetAsideAt: snapshot.archivedAt, reason: snapshot.reason } });
            }
            const count = (s) => results.filter((r) => r.status === s).length;
            return { restored: count('RESTORED'), alreadyActive: count('ALREADY_ACTIVE'), refused: count('DUPLICATE_ACTIVE'), notFound: count('NOT_FOUND'), results };
        });
    }
};
/** Why guests cannot be restored for this event right now, or null. */
function restoreBlock(event) {
    if (event.status === Event_1.EventStatus.CANCELLED)
        return 'Guests cannot be restored for a cancelled event.';
    if (event.status === Event_1.EventStatus.COMPLETED || event.closedAt || (0, eventLifecycle_1.eventHasEnded)(event))
        return 'Guests cannot be restored for a completed event.';
    return null;
}
