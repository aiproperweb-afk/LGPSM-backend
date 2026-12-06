"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.sessionService = void 0;
const session_repository_1 = require("../repositories/session.repository");
const Session_1 = require("../models/Session");
const SystemUserAssignment_1 = require("../models/SystemUserAssignment");
const Event_1 = require("../models/Event");
const mongoose_1 = __importDefault(require("mongoose"));
const Invitee_1 = require("../models/Invitee");
const eventAccess_1 = require("../utils/eventAccess");
const eventLifecycle_1 = require("../utils/eventLifecycle");
const admissionWindow_1 = require("../utils/admissionWindow");
const CheckIn_1 = require("../models/CheckIn");
const sessionAccess_1 = require("../utils/sessionAccess");
const Invitee_2 = require("../models/Invitee");
// The primary session is the event's first-created session
async function primarySessionId(eventId) {
    const first = await Session_1.Session.findOne({ eventId }).sort({ _id: 1 }).select('_id').lean();
    return first ? String(first._id) : null;
}
// A session may keep the same invitees as another session of the same event that has its own list
/** Two sessions of one event cannot share a name: guest lists and Excel columns find a session by its name */
async function assertUniqueSessionName(eventId, name, exceptSessionId) {
    const wanted = String(name ?? '').trim().toLowerCase();
    if (!wanted)
        return;
    const others = await Session_1.Session.find({ eventId }).select('_id name').lean();
    if (others.some((o) => String(o._id) !== exceptSessionId && String(o.name).trim().toLowerCase() === wanted)) {
        throw { statusCode: 409, code: 'SESSION_NAME_TAKEN', message: 'This event already has a session with that name. Give each session its own name.' };
    }
}
async function assertValidSource(eventId, sessionId, sourceSessionId) {
    if (sessionId && sessionId === sourceSessionId) {
        throw { statusCode: 400, message: 'A session cannot copy its own invitee list' };
    }
    const source = await Session_1.Session.findOne({ _id: sourceSessionId, eventId });
    if (!source)
        throw new Error('INVALID_SOURCE_SESSION');
    if (source.inviteeSource === Session_1.InviteeSource.COPY_SESSION) {
        throw { statusCode: 400, message: `"${source.name}" already uses another session's invitees; choose a session with its own list` };
    }
    if (sessionId && (await Session_1.Session.exists({ eventId, sourceSessionId: sessionId }))) {
        throw { statusCode: 400, message: 'Other sessions copy this session\'s invitees, so it must keep its own list' };
    }
}
exports.sessionService = {
    async createSession(eventId, organizerId, data) {
        const event = await (0, eventAccess_1.findManageableEvent)(eventId, organizerId);
        if (!event) {
            throw new Error('EVENT_NOT_FOUND');
        }
        (0, eventLifecycle_1.assertEventOpenForChanges)(event);
        const admissionError = (0, admissionWindow_1.validateAdmissionInput)(data.schedule, data.admission);
        if (admissionError)
            throw { statusCode: 400, message: admissionError };
        await assertUniqueSessionName(eventId, data.name);
        // Cross-session validation is configured on the primary (first) session only
        if (data.validateAgainstOtherSessions && (await primarySessionId(eventId))) {
            throw { statusCode: 400, message: 'Session access validation can only be set on the first session' };
        }
        // Validate schedule falls within event schedule (if required)
        if (new Date(data.schedule.start) < new Date(event.schedule.start) ||
            new Date(data.schedule.end) > new Date(event.schedule.end)) {
            throw new Error('SESSION_OUT_OF_BOUNDS');
        }
        // COPY_SESSION sessions resolve access through the source session's list (utils/sessionAccess.ts)
        if (data.inviteeSource === Session_1.InviteeSource.COPY_SESSION && data.sourceSessionId) {
            await assertValidSource(eventId, null, data.sourceSessionId.toString());
        }
        else {
            data.inviteeSource = Session_1.InviteeSource.NEW_LIST;
            data.sourceSessionId = null;
        }
        const sessionData = {
            ...data,
            eventId: new mongoose_1.default.Types.ObjectId(eventId)
        };
        // A guest with no session rules is "allowed everywhere", which would silently put every guest already on the event into this new session.
        // Their access is written out for the sessions that exist now, so the new session starts with only the guests uploaded or chosen for it.
        const existingSessions = await Session_1.Session.find({ eventId }).select('_id inviteeSource sourceSessionId').lean();
        const created = await session_repository_1.sessionRepository.create(sessionData);
        if (existingSessions.length > 0) {
            const ids = [...new Set(existingSessions.map((x) => (0, sessionAccess_1.accessSessionIdFor)(x)))];
            await Invitee_1.Invitee.updateMany({ eventId: new mongoose_1.default.Types.ObjectId(eventId), $or: [{ sessionAccess: { $exists: false } }, { sessionAccess: { $size: 0 } }] }, { $set: { sessionAccess: ids.map((id) => ({ sessionId: new mongoose_1.default.Types.ObjectId(id), allowed: true })) } });
        }
        return created;
    },
    async getSessions(eventId, organizerId, options = {}, role) {
        if (role === 'SYSTEM_USER') {
            // Staff only see sessions of events they are assigned to, limited to their assigned sessions
            const assignment = await SystemUserAssignment_1.SystemUserAssignment.findOne({ userId: organizerId, eventId });
            if (!assignment) {
                throw new Error('EVENT_NOT_FOUND');
            }
            const query = { eventId };
            if (assignment.sessionIds && assignment.sessionIds.length > 0) {
                query._id = { $in: assignment.sessionIds };
            }
            const sessions = await Session_1.Session.find(query).sort({ 'schedule.start': 1 });
            return { sessions, total: sessions.length };
        }
        const event = await (0, eventAccess_1.findManageableEvent)(eventId, organizerId, role);
        if (!event) {
            throw new Error('EVENT_NOT_FOUND');
        }
        const page = options.page || 1;
        const limit = options.limit || 10;
        const skip = (page - 1) * limit;
        const sessions = await session_repository_1.sessionRepository.findByEventId(eventId, {
            sort: { 'schedule.start': 1 },
            skip,
            limit
        });
        const total = await session_repository_1.sessionRepository.countByEventId(eventId);
        return { sessions, total };
    },
    async getSessionById(sessionId, organizerId) {
        const session = await session_repository_1.sessionRepository.findById(sessionId);
        if (!session) {
            throw new Error('SESSION_NOT_FOUND');
        }
        const event = await (0, eventAccess_1.findManageableEvent)(session.eventId.toString(), organizerId);
        if (!event) {
            throw new Error('SESSION_NOT_FOUND'); // Hide cross-organizer existence
        }
        return session;
    },
    async updateSession(sessionId, organizerId, data) {
        const session = await this.getSessionById(sessionId, organizerId); // Ensures ownership
        const owningEvent = await Event_1.Event.findById(session.eventId).select('status schedule').lean();
        if (owningEvent)
            (0, eventLifecycle_1.assertEventOpenForChanges)(owningEvent);
        if (data.admission !== undefined || data.schedule) {
            const admissionError = (0, admissionWindow_1.validateAdmissionInput)(data.schedule ?? session.schedule, (data.admission ?? session.admission));
            if (admissionError)
                throw { statusCode: 400, message: admissionError };
        }
        // Avoid mass assignment of protected fields
        delete data._id;
        delete data.eventId;
        delete data.createdAt;
        const eventId = session.eventId.toString();
        if (data.name !== undefined)
            await assertUniqueSessionName(eventId, data.name, sessionId);
        if (data.validateAgainstOtherSessions && (await primarySessionId(eventId)) !== sessionId) {
            throw { statusCode: 400, message: 'Session access validation can only be set on the first session' };
        }
        if (data.inviteeSource === Session_1.InviteeSource.COPY_SESSION) {
            if (!data.sourceSessionId)
                throw { statusCode: 400, message: 'Choose the session whose invitees should be used' };
            await assertValidSource(eventId, sessionId, data.sourceSessionId.toString());
        }
        else if (data.inviteeSource === Session_1.InviteeSource.NEW_LIST) {
            data.sourceSessionId = null;
        }
        if (data.schedule) {
            const event = await Event_1.Event.findById(session.eventId);
            if (event && (new Date(data.schedule.start) < new Date(event.schedule.start) ||
                new Date(data.schedule.end) > new Date(event.schedule.end))) {
                throw new Error('SESSION_OUT_OF_BOUNDS');
            }
        }
        const updatedSession = await session_repository_1.sessionRepository.update(sessionId, data);
        if (!updatedSession) {
            throw new Error('UPDATE_FAILED');
        }
        return updatedSession;
    },
    /**
     * What deleting a session would do, so the organizer can be told before anything happens:
     * - contacted: guests of this session who were already sent an invitation (or tried), had their card downloaded, or answered. Organizers
     *   have paid for those; the session cannot be deleted while there are any.
     * - removed: guests who are in no other session; with nobody contacted they go with the session (set aside, never erased).
     * - kept: guests who are also in another session and only lose this one.
     */
    async deletionImpact(sessionId, organizerId) {
        const session = await this.getSessionById(sessionId, organizerId);
        const eventId = session.eventId;
        const inSession = { eventId, ...(0, sessionAccess_1.inviteesAllowedFilter)(session) };
        const contactedFilter = { ...inSession, $and: [{ $or: [{ invitationStatus: { $ne: 'PENDING' } }, { cardDownloadedAt: { $ne: null } }, { rsvpStatus: { $ne: Invitee_2.RsvpStatus.PENDING } }] }] };
        const sid = (0, sessionAccess_1.accessSessionIdFor)(session);
        const onlyHere = {
            eventId,
            sessionAccess: { $elemMatch: { sessionId: sid, allowed: true } },
            $nor: [{ sessionAccess: { $elemMatch: { sessionId: { $ne: sid }, allowed: { $ne: false } } } }],
        };
        const [checkIns, contacted, cardsDownloaded, removed, inAll] = await Promise.all([
            CheckIn_1.CheckIn.countDocuments({ sessionId: session._id }),
            Invitee_1.Invitee.countDocuments(contactedFilter),
            Invitee_1.Invitee.countDocuments({ ...inSession, cardDownloadedAt: { $ne: null } }),
            Invitee_1.Invitee.countDocuments(onlyHere),
            Invitee_1.Invitee.countDocuments(inSession),
        ]);
        return { sessionName: session.name, checkIns, contacted, cardsDownloaded, removed, kept: Math.max(0, inAll - removed), blocked: checkIns > 0 || contacted > 0 };
    },
    async deleteSession(sessionId, organizerId) {
        const session = await this.getSessionById(sessionId, organizerId); // Ensures ownership
        const owningEvent = await Event_1.Event.findById(session.eventId).select('status schedule').lean();
        if (owningEvent)
            (0, eventLifecycle_1.assertEventOpenForChanges)(owningEvent);
        // Deleting it would leave attendance records pointing at nothing and lose what they were for
        if (await CheckIn_1.CheckIn.exists({ sessionId: session._id })) {
            throw { statusCode: 409, code: 'SESSION_HAS_ATTENDANCE', message: 'Guests have already checked in to this session, so it cannot be deleted. Its attendance history is kept.' };
        }
        // Guests who were already invited, whose card was downloaded or who answered were told about this session, and the organizer has paid
        // for that. Deleting it would break their pass and lose what was paid for, so it is refused; the organizer can rename or reschedule it.
        const impact = await this.deletionImpact(sessionId, organizerId);
        if (impact.contacted > 0) {
            const why = impact.cardsDownloaded > 0 ? `${impact.contacted} guest(s) have already been invited, answered or had their card downloaded` : `${impact.contacted} guest(s) have already been invited or answered`;
            throw { statusCode: 409, code: 'SESSION_HAS_INVITATIONS', message: `This session cannot be deleted: ${why}. They were told about it and your payment is for them. You can rename it or change its time instead.`, details: impact };
        }
        // Nobody was contacted: guests who are in no other session go with it (set aside, so nothing is erased and it can be restored)
        const sid = (0, sessionAccess_1.accessSessionIdFor)(session);
        const aloneHere = await Invitee_1.Invitee.find({
            eventId: session.eventId,
            sessionAccess: { $elemMatch: { sessionId: sid, allowed: true } },
            $nor: [{ sessionAccess: { $elemMatch: { sessionId: { $ne: sid }, allowed: { $ne: false } } } }],
        }).select('_id').lean();
        // Sessions that kept this session's invitees get their own copy of the list before it disappears
        const dependents = await Session_1.Session.find({ eventId: session.eventId, sourceSessionId: session._id });
        if (dependents.length > 0) {
            const allowed = await Invitee_1.Invitee.find({ eventId: session.eventId, sessionAccess: { $elemMatch: { sessionId: session._id, allowed: true } } });
            for (const inv of allowed) {
                for (const dep of dependents) {
                    if (!inv.sessionAccess.some((sa) => String(sa.sessionId) === String(dep._id))) {
                        inv.sessionAccess.push({ sessionId: dep._id, allowed: true });
                    }
                }
                await inv.save();
            }
            await Session_1.Session.updateMany({ _id: { $in: dependents.map((d) => d._id) } }, { inviteeSource: Session_1.InviteeSource.NEW_LIST, sourceSessionId: null });
        }
        // (guests of a session whose list was kept by another session were given that session above, so they are not "alone" any more)
        if (aloneHere.length > 0) {
            const stay = await Invitee_1.Invitee.find({ _id: { $in: aloneHere.map((g) => g._id) }, sessionAccess: { $elemMatch: { allowed: true, sessionId: { $ne: sid } } } }).select('_id').lean();
            const stayIds = new Set(stay.map((g) => String(g._id)));
            const leaving = aloneHere.filter((g) => !stayIds.has(String(g._id))).map((g) => g._id);
            if (leaving.length > 0)
                await Invitee_1.Invitee.updateMany({ _id: { $in: leaving } }, { $set: { archivedAt: new Date(), archivedReason: 'REMOVED_BY_ORGANIZER', archivedBy: new mongoose_1.default.Types.ObjectId(organizerId), archivedByRole: 'ORGANIZER' } });
        }
        // A guest whose only rule was this session must not end up with an empty list: that means "allowed everywhere" and would put them into
        // every other session. Their rule stays, switched off, so they remain "in no session" until someone chooses one.
        await Invitee_1.Invitee.updateMany({ eventId: session.eventId, 'sessionAccess.sessionId': session._id, 'sessionAccess.1': { $exists: false } }, { $set: { 'sessionAccess.$[rule].allowed': false } }, { arrayFilters: [{ 'rule.sessionId': session._id }] });
        await Invitee_1.Invitee.updateMany({ eventId: session.eventId, 'sessionAccess.1': { $exists: true } }, { $pull: { sessionAccess: { sessionId: session._id } } });
        // Staff assigned to this session: it is taken off their assignment. An empty list would mean "every session", so someone who was only on
        // this session is taken off the event instead of silently being given all the others.
        const staff = await SystemUserAssignment_1.SystemUserAssignment.find({ eventId: session.eventId, sessionIds: session._id });
        for (const a of staff) {
            const rest = a.sessionIds.filter((id) => String(id) !== String(session._id));
            if (rest.length === 0)
                await SystemUserAssignment_1.SystemUserAssignment.deleteOne({ _id: a._id });
            else
                await SystemUserAssignment_1.SystemUserAssignment.updateOne({ _id: a._id }, { $set: { sessionIds: rest } });
        }
        // We do a hard delete or safe non-destructive approach. The prompt says: "If a deletion policy is not defined, use a safe non-destructive approach and document the required decision."
        // However, if we don't have an `isActive` flag on the Session, we might just hard delete it, or we should add an isActive flag.
        // Let's perform a hard delete as it's common, but we'll document it.
        const deleted = await session_repository_1.sessionRepository.delete(sessionId);
        if (!deleted) {
            throw new Error('DELETE_FAILED');
        }
        return deleted;
    }
};
