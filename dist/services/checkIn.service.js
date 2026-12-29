"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.checkInService = exports.AdmissionError = void 0;
const admissionQueue_1 = require("../utils/admissionQueue");
const mongoose_1 = __importDefault(require("mongoose"));
const transactions_1 = require("../utils/transactions");
const alert_service_1 = require("./alert.service");
const CheckIn_1 = require("../models/CheckIn");
const Event_1 = require("../models/Event");
const Invitee_1 = require("../models/Invitee");
const Session_1 = require("../models/Session");
const User_1 = require("../models/User");
const SystemUserAssignment_1 = require("../models/SystemUserAssignment");
const checkIn_repository_1 = require("../repositories/checkIn.repository");
const invitation_util_1 = require("../utils/invitation.util");
const Invitation_1 = require("../models/Invitation");
const CredentialEvent_1 = require("../models/CredentialEvent");
const qrPayload_1 = require("../utils/qrPayload");
const sessionAccess_1 = require("../utils/sessionAccess");
const clock_1 = require("../utils/clock");
const admissionWindow_1 = require("../utils/admissionWindow");
const guestCount_1 = require("../utils/guestCount");
const whatsapp_service_1 = require("./whatsapp.service");
const CardNumber_1 = require("../models/CardNumber");
const cardNumber_service_1 = require("./cardNumber.service");
/**
 * Core service for event check-in operations (QR scanning and manual entry).
 *
 * Order of checks (first failure wins, nothing is written until all pass):
 *   1 staff identity (route)  2 assignment to the event  3 event status  4 admission window (server clock)
 *   5 credential (known, current, not revoked)  6 required session / session window / guest access
 *   7 repeat-entry rules  8 attendance record (unique index decides concurrent scans)
 *
 * Security & Access Rules:
 * - Admin/Organizer: Full check-in access for owned events.
 * - System User (Staff): Allowed only if assigned to the event and specific session.
 * - Token Validation: Parses QR payloads securely using `parseInvitationQrPayload` and hashes tokens
 *   to query MongoDB (`qrTokenHash`). Superseded tokens from older invitation resends are rejected (`QR_TOKEN_SUPERSEDED`).
 * - RSVP Eligibility: Rejects guests with DECLINED/PENDING status based on event RSVP settings.
 * - Guest limit: a pass admits as many people as its "No of Guests" in each session (both access-control settings). One attendance
 *   record per guest and session counts them (`scanCount`); once full, further scans are refused (`ONLY_ONCE_VIOLATION`, or
 *   `DUPLICATE_CHECKIN` for an entry without a session).
 *   - Primary Session Rule: When primary session `validateAgainstOtherSessions` is active, guests must
 *     check in to the primary session first before entering secondary sessions (`PRIMARY_SESSION_CHECKIN_REQUIRED`).
 */
const QR_REJECTIONS = {
    EMPTY: 'QR_PAYLOAD_REQUIRED',
    UNSUPPORTED_FORMAT: 'QR_FORMAT_UNSUPPORTED',
    UNTRUSTED_URL: 'QR_URL_UNTRUSTED',
    PREVIEW_SAMPLE: 'QR_PREVIEW_SAMPLE',
};
const admissions = new admissionQueue_1.BatchQueue(async (eventId, items) => {
    if (items.length > 1) {
        try {
            return await admitTogether(eventId, items);
        }
        catch (e) {
            // another server instance admitted one of these guests a moment ago: each is then saved on its own, so only that one is affected
            if (e?.code !== 11000 && e?.name !== 'ValidationError')
                throw e;
        }
    }
    const answers = [];
    for (const item of items)
        answers.push(await admitAlone(item).catch((e) => (e instanceof Error ? e : new Error(String(e)))));
    return answers;
});
const admitAlone = ({ event, now, qr, create, write }) => exports.checkInService.gated(event, now, qr, {
    write: async (session) => (create ? (await CheckIn_1.CheckIn.create([create], { session }))[0] : write(session)),
    undo: async () => undefined // (only reached with transactions, which undo themselves)
});
/** Same place for the same guest: only one of these can become a record */
const placeOf = (c) => `${c.inviteeId}|${c.sessionId ?? ''}`;
/** Saves several admissions of one event in a single transaction, with the event's counter moved by exactly the number admitted */
async function admitTogether(eventId, items) {
    const session = await mongoose_1.default.startSession();
    try {
        let answers = [];
        await session.withTransaction(async () => {
            answers = [];
            const gate = await Event_1.Event.findOneAndUpdate({ _id: eventId, status: Event_1.EventStatus.PUBLISHED }, { $inc: { admissionSeq: items.length } }, { returnDocument: 'after', session, timestamps: false });
            const current = gate ?? await Event_1.Event.findById(eventId).session(session);
            items.forEach((item, i) => {
                try {
                    exports.checkInService.assertEventAdmitting(current ?? item.event, item.now, item.qr);
                    if (!gate)
                        throw new Error('EVENT_NOT_PUBLISHED');
                }
                catch (e) {
                    answers[i] = e;
                }
            });
            if (!gate)
                return;
            const fresh = items.map((item, i) => ({ item, i })).filter(({ item, i }) => item.create && !answers[i]);
            if (fresh.length) {
                const there = await CheckIn_1.CheckIn.find({ eventId, inviteeId: { $in: fresh.map(({ item }) => item.create.inviteeId) } }).select('inviteeId sessionId').session(session).lean();
                const taken = new Set(there.map(placeOf));
                const add = fresh.filter(({ item, i }) => {
                    const place = placeOf(item.create);
                    // answered like the unique index would: the caller then counts this person on the record that is there
                    if (taken.has(place)) {
                        answers[i] = Object.assign(new Error('E11000 already checked in'), { code: 11000 });
                        return false;
                    }
                    taken.add(place);
                    return true;
                });
                const saved = add.length ? await CheckIn_1.CheckIn.insertMany(add.map(({ item }) => item.create), { session }) : [];
                add.forEach(({ i }, n) => { answers[i] = saved[n]; });
            }
            for (let i = 0; i < items.length; i += 1)
                if (items[i].write && !answers[i])
                    answers[i] = await items[i].write(session);
            const refused = answers.filter((a) => a === null || a instanceof Error).length; // (null: the pass was already full)
            if (refused)
                await Event_1.Event.updateOne({ _id: eventId }, { $inc: { admissionSeq: -refused } }, { session, timestamps: false });
        });
        return answers;
    }
    finally {
        await session.endSession();
    }
}
/** Arrivals are told to the organizer as a running count, gathered so that a busy door does not rewrite the same notice for every scan */
const arrivals = new admissionQueue_1.Tally(async ({ userId, event }, count) => {
    const staff = await User_1.User.findById(userId).select('fullName').lean();
    await alert_service_1.alertService.guestCheckedIn(event, staff?.fullName || 'a staff member', count);
});
/** How many people an attendance record has let in */
const admittedOn = (record) => record.scanCount ?? 1;
/** Everyone the pass admits is already in. The code is the one the scanners know; the counts let them say it clearly. */
const guestLimitReached = (code, invitee, record) => Object.assign(new Error(code), { guestCount: (0, guestCount_1.guestLimit)(invitee), admitted: admittedOn(record) });
/** A time-based refusal that carries the window so the response can say when check-in opens or closed. */
class AdmissionError extends Error {
    code;
    opensAt;
    closesAt;
    constructor(code, opensAt, closesAt) {
        super(code);
        this.code = code;
        this.opensAt = opensAt;
        this.closesAt = closesAt;
    }
    /** Staff-facing sentence; times are written in the platform timezone */
    describe() {
        switch (this.code) {
            case 'ADMISSION_NOT_OPEN': return `Check-in has not opened yet. It opens on ${(0, admissionWindow_1.formatAdmissionTime)(this.opensAt)}.`;
            case 'SESSION_NOT_OPEN': return `Check-in for this session has not opened yet. It opens on ${(0, admissionWindow_1.formatAdmissionTime)(this.opensAt)}.`;
            case 'SESSION_CLOSED': return `Check-in for this session ended on ${(0, admissionWindow_1.formatAdmissionTime)(this.closesAt)}.`;
            case 'CREDENTIAL_EXPIRED': return `This access pass has expired. Event admission ended on ${(0, admissionWindow_1.formatAdmissionTime)(this.closesAt)}.`;
            default: return `Event admission has ended. It closed on ${(0, admissionWindow_1.formatAdmissionTime)(this.closesAt)}.`;
        }
    }
}
exports.AdmissionError = AdmissionError;
exports.checkInService = {
    /**
     * Processes a QR scan check-in attempt.
     * Validates QR payload, token hash lookup, staff assignment, RSVP eligibility, and session access rules.
     */
    async scanCheckIn(actor, dto) {
        const parsed = (0, qrPayload_1.parseInvitationQrPayload)(dto.qrCode);
        if (!parsed.ok) {
            throw new Error(QR_REJECTIONS[parsed.reason]);
        }
        // The server clock decides every time-based rule; the device's clock is never consulted
        const now = clock_1.clock.now();
        // When the scanner names the event, who may act and what state the event is in are settled before the pass is
        // looked at, so a stranger or a closed door learns nothing about the credential.
        // (The pass is looked up at the same moment, to save a round trip to the database at the door; its result is only used after
        // the actor and the event have been accepted, so nothing about it is revealed to someone who is not allowed.)
        const tokenHash = (0, invitation_util_1.hashToken)(parsed.token);
        const [checked, invitee] = await Promise.all([
            dto.eventId ? this.validateActorAndEvent(actor, dto.eventId) : Promise.resolve(null),
            Invitee_1.Invitee.findOne({ qrTokenHash: tokenHash }),
        ]);
        let context = checked;
        if (context)
            this.assertEventAdmitting(context.event, now, true);
        if (!invitee) {
            // A token from an earlier send/resend is replaced by the newest one
            const superseded = (await Invitation_1.Invitation.exists({ tokenHash })) || (await CredentialEvent_1.CredentialEvent.exists({ tokenHash }));
            throw new Error(superseded ? 'QR_TOKEN_SUPERSEDED' : 'INVALID_QR_TOKEN');
        }
        const eventId = invitee.eventId.toString();
        if (dto.eventId && dto.eventId !== eventId) {
            throw new Error('EVENT_MISMATCH');
        }
        if (!context) {
            context = await this.validateActorAndEvent(actor, eventId);
            this.assertEventAdmitting(context.event, now, true);
        }
        const { event, assignment } = context;
        return this.admit({ actor, event, assignment, invitee, sessionId: dto.sessionId, method: CheckIn_1.CheckInMethod.QR, now });
    },
    async manualCheckIn(actor, dto) {
        if (!dto.eventId) {
            throw new Error('EVENT_ID_REQUIRED');
        }
        const now = clock_1.clock.now();
        const { event, assignment } = await this.validateActorAndEvent(actor, dto.eventId);
        this.assertEventAdmitting(event, now, false);
        let invitee = null;
        if (dto.cardNumber) {
            // the number names one pass, so it admits only while that pass is the guest's current one, exactly like its QR code
            const card = await CardNumber_1.CardNumber.findOne({ eventId: dto.eventId, number: (0, cardNumber_service_1.formatCardNumber)(Number(dto.cardNumber.replace(/\D/g, ''))) }).lean();
            if (!card)
                throw new Error('CARD_NUMBER_NOT_FOUND');
            invitee = await Invitee_1.Invitee.findOne({ eventId: dto.eventId, qrTokenHash: card.tokenHash });
            if (!invitee)
                throw new Error('CARD_NUMBER_SUPERSEDED');
        }
        else if (dto.inviteeId) {
            invitee = await Invitee_1.Invitee.findOne({ _id: dto.inviteeId, eventId: dto.eventId });
        }
        else if (dto.email) {
            invitee = await Invitee_1.Invitee.findOne({ eventId: dto.eventId, email: dto.email.trim().toLowerCase() });
        }
        else if (dto.mobile) {
            // the number as staff typed it, or the same number in any other format (the stored comparison key)
            invitee = await Invitee_1.Invitee.findOne({ eventId: dto.eventId, $or: [{ mobile: dto.mobile.trim() }, { mobileKey: (0, whatsapp_service_1.normalizePhoneNumber)(dto.mobile) || dto.mobile.trim() }] });
        }
        if (!invitee) {
            throw new Error('INVITEE_NOT_FOUND');
        }
        return this.admit({ actor, event, assignment, invitee, sessionId: dto.sessionId, method: CheckIn_1.CheckInMethod.MANUAL, now });
    },
    /**
     * Steps 5-8 shared by QR and manual entry. Everything that can refuse runs before the single write, and the write
     * itself is guarded by the unique {event, invitee, session} index, so two scans racing each other produce one
     * attendance record and one refusal.
     */
    async admit(args) {
        const { actor, event, assignment, invitee, sessionId, method, now } = args;
        const eventId = String(event._id);
        if (invitee.credentialRevokedAt) {
            throw new Error('CREDENTIAL_REVOKED');
        }
        // Staff limited to certain sessions must say which one: leaving it out would otherwise be an event-wide entry that
        // skips the restriction.
        if (actor.role === User_1.Role.SYSTEM_USER && assignment?.sessionIds?.length > 0 && !sessionId) {
            throw new Error('SESSION_REQUIRED');
        }
        if (sessionId) {
            await this.validateStaffSessionAccess(actor, assignment, sessionId);
        }
        await this.validateInviteeEligibility(invitee, event);
        let session = null;
        let existing = null;
        // "No restriction": the pass can be scanned again, for as long as the session (or the event) is open
        let unlimited = false;
        if (sessionId) {
            session = await this.validateSessionAndRules(invitee, eventId, sessionId, now, event);
            existing = session._existingCheckIn;
            unlimited = session.accessControl === Session_1.AccessControl.NO_RESTRICTION;
        }
        else {
            // An entry without a session follows the sessions' own setting: all "No restriction" re-enters freely, all "Only once" counts the
            // pass's guests; a mix of the two has no single rule, so the scan has to say which session it is for.
            const settings = (await Session_1.Session.find({ eventId }).select('accessControl').lean()).map((x) => x.accessControl === Session_1.AccessControl.NO_RESTRICTION);
            if (settings.length && settings.some(Boolean) && !settings.every(Boolean))
                throw new Error('SESSION_REQUIRED_MIXED');
            unlimited = settings.length > 0 && settings.every(Boolean);
            existing = await checkIn_repository_1.checkInRepository.findEventWideCheckIn(invitee._id.toString(), eventId);
            if (existing && !unlimited && admittedOn(existing) >= (0, guestCount_1.guestLimit)(invitee))
                throw guestLimitReached('DUPLICATE_CHECKIN', invitee, existing);
        }
        const qr = method === CheckIn_1.CheckInMethod.QR;
        const full = sessionId ? 'ONLY_ONCE_VIOLATION' : 'DUPLICATE_CHECKIN';
        // The pass already let someone in here: the next person of the same invitation is counted on that record
        if (existing)
            return this.admitAnother({ actor, event, existing, invitee, session, now, qr, full, unlimited });
        let checkIn;
        try {
            checkIn = await this.commitAdmission(event, {
                eventId: new mongoose_1.default.Types.ObjectId(eventId),
                inviteeId: invitee._id,
                sessionId: sessionId ? new mongoose_1.default.Types.ObjectId(sessionId) : null,
                checkInMethod: method,
                checkedInBy: new mongoose_1.default.Types.ObjectId(actor.userId),
                checkInAt: now
            }, now, qr);
        }
        catch (e) {
            // two first scans of the same pass at the same instant: the loser is counted on the winner's record, if there is room
            if (e?.code === 11000) {
                const winner = sessionId
                    ? await checkIn_repository_1.checkInRepository.findByInviteeAndSession(invitee._id.toString(), String(sessionId))
                    : await checkIn_repository_1.checkInRepository.findEventWideCheckIn(invitee._id.toString(), eventId);
                if (winner)
                    return this.admitAnother({ actor, event, existing: winner, invitee, session, now, qr, full, unlimited });
            }
            throw e;
        }
        this.announceArrival(actor, event);
        return this.formatCheckInResponse(checkIn, invitee, session);
    },
    /** The organizer and the administrators are told as guests arrive (a running count, never one notice per scan) */
    announceArrival(actor, event) {
        arrivals.add(String(event._id), { userId: actor.userId, event });
    },
    /**
     * The one place a new attendance record is written (see `gated`).
     */
    async commitAdmission(event, data, now, qr) {
        if (await (0, transactions_1.supportsTransactions)())
            return admissions.add(String(event._id), { event, now, qr, create: data });
        return this.gated(event, now, qr, {
            write: async (session) => (session ? (await CheckIn_1.CheckIn.create([data], { session }))[0] : checkIn_repository_1.checkInRepository.create(data)),
            undo: async (created) => { await CheckIn_1.CheckIn.deleteOne({ _id: created._id }); }
        });
    },
    /**
     * Every admission is written here, whether it creates the attendance record or counts one more person on it. Reading the event's
     * status earlier and writing later would leave a gap in which a cancel/close could commit in between, so the write is tied to the event
     * document itself:
     *
     *  - Where MongoDB supports transactions (Atlas, any replica set) the write runs in a transaction that FIRST updates the
     *    event (`admissionSeq`+1, only while it is PUBLISHED). Cancel and close update that same document, so MongoDB makes the
     *    two conflict and serialises them: either the check-in commits first and is legitimate attendance, or the cancel/close
     *    commits first and the check-in's conditional update matches nothing, so it is refused and nothing is written.
     *  - Where it does not (a standalone mongod used in local development), the event is claimed the same way, the write is
     *    made, and the event is read again; if it is no longer open the write is undone and the scan refused.
     *    That reverses an admission that was never acknowledged to anyone, but it is not crash-safe like a transaction.
     *
     * Scans arriving together share one such transaction (`admissions` below): they all change the same event, and on their own they would
     * collide and start again. Nothing about the ordering above changes.
     */
    async gated(event, now, qr, op) {
        const eventId = event._id;
        const refuseClosed = async (session) => {
            const fresh = await Event_1.Event.findById(eventId).session(session ?? null);
            this.assertEventAdmitting(fresh ?? event, now, qr);
            throw new Error('EVENT_NOT_PUBLISHED');
        };
        if (await (0, transactions_1.supportsTransactions)()) {
            const session = await mongoose_1.default.startSession();
            try {
                let written;
                await session.withTransaction(async () => {
                    const gate = await Event_1.Event.findOneAndUpdate({ _id: eventId, status: Event_1.EventStatus.PUBLISHED }, { $inc: { admissionSeq: 1 } }, { returnDocument: 'after', session, timestamps: false });
                    if (!gate)
                        await refuseClosed(session);
                    // the window is judged on the event exactly as this transaction sees it (it may have just been changed)
                    this.assertEventAdmitting(gate, now, qr);
                    written = await op.write(session);
                    // a full pass admitted nobody, so the event's counter does not move either
                    if (written === null)
                        await Event_1.Event.updateOne({ _id: eventId }, { $inc: { admissionSeq: -1 } }, { session, timestamps: false });
                });
                return written;
            }
            finally {
                await session.endSession();
            }
        }
        const claimed = await Event_1.Event.updateOne({ _id: eventId, status: Event_1.EventStatus.PUBLISHED }, { $inc: { admissionSeq: 1 } }, { timestamps: false });
        if (!claimed.matchedCount)
            await refuseClosed();
        const written = await op.write();
        const stillOpen = await Event_1.Event.exists({ _id: eventId, status: Event_1.EventStatus.PUBLISHED });
        if (!stillOpen) {
            await op.undo(written);
            await refuseClosed();
        }
        return written;
    },
    /**
     * Event status and admission window. `qr` only changes which word is used once the window has ended: a pass is
     * "expired" at that moment (a QR pass has no life of its own beyond the event's window), a manual entry is simply
     * "closed". Both stay refused for ever after, because the check is made on every request, not by a job.
     */
    assertEventAdmitting(event, now, qr) {
        if (event.status === Event_1.EventStatus.CANCELLED)
            throw new Error('EVENT_CANCELLED');
        if (event.status === Event_1.EventStatus.COMPLETED)
            throw new Error('EVENT_COMPLETED');
        if (event.status !== Event_1.EventStatus.PUBLISHED)
            throw new Error('EVENT_NOT_PUBLISHED');
        const window = (0, admissionWindow_1.effectiveAdmission)(event);
        if (!window)
            return; // an event without usable times is not time-gated
        const state = (0, admissionWindow_1.admissionState)(window, now);
        if (state === 'NOT_OPEN')
            throw new AdmissionError('ADMISSION_NOT_OPEN', window.opensAt, window.closesAt);
        if (state === 'CLOSED')
            throw new AdmissionError(qr ? 'CREDENTIAL_EXPIRED' : 'ADMISSION_CLOSED', window.opensAt, window.closesAt);
    },
    async getCheckIns(actor, eventId, options) {
        const { assignment } = await this.validateActorAndEvent(actor, eventId);
        const page = options.page && options.page > 0 ? options.page : 1;
        const limit = options.limit && options.limit > 0 ? Math.min(options.limit, 1000) : 20;
        const skip = (page - 1) * limit;
        let allowedSessionIds = undefined;
        if (actor.role === User_1.Role.SYSTEM_USER && assignment) {
            if (assignment.sessionIds && assignment.sessionIds.length > 0) {
                allowedSessionIds = assignment.sessionIds.map((id) => id.toString());
            }
        }
        if (options.sessionId) {
            if (actor.role === User_1.Role.SYSTEM_USER && allowedSessionIds && !allowedSessionIds.includes(options.sessionId)) {
                throw new Error('STAFF_SESSION_FORBIDDEN');
            }
        }
        const records = await checkIn_repository_1.checkInRepository.findEventCheckIns(eventId, {
            sessionId: options.sessionId,
            checkInMethod: options.checkInMethod,
            allowedSessionIds,
            skip,
            limit
        });
        const total = await checkIn_repository_1.checkInRepository.countEventCheckIns(eventId, {
            sessionId: options.sessionId,
            checkInMethod: options.checkInMethod,
            allowedSessionIds
        });
        const sanitizedRecords = records.map(record => {
            const invitee = record.inviteeId;
            const session = record.sessionId;
            const checkedInBy = record.checkedInBy;
            return {
                _id: record._id,
                eventId: record.eventId,
                checkInMethod: record.checkInMethod,
                checkInAt: record.checkInAt,
                admitted: admittedOn(record),
                scanCount: admittedOn(record),
                guestCount: invitee ? (0, guestCount_1.guestLimit)(invitee) : 1,
                lastScanAt: record.lastScanAt ?? null,
                invitee: invitee ? {
                    _id: invitee._id,
                    name: invitee.name,
                    email: invitee.email,
                    mobile: invitee.mobile,
                    dietaryPreference: invitee.dietaryPreference,
                    rsvpStatus: invitee.rsvpStatus,
                    guestCount: (0, guestCount_1.guestLimit)(invitee)
                } : null,
                session: session ? {
                    _id: session._id,
                    name: session.name,
                    schedule: session.schedule
                } : null,
                checkedInBy: checkedInBy ? {
                    _id: checkedInBy._id,
                    fullName: checkedInBy.fullName,
                    email: checkedInBy.email,
                    role: checkedInBy.role
                } : record.checkedInBy
            };
        });
        return {
            checkIns: sanitizedRecords,
            total,
            page,
            limit,
            totalPages: Math.ceil(total / limit)
        };
    },
    // Helper Methods
    async validateActorAndEvent(actor, eventId) {
        // the staff assignment is read together with the event (one round trip); it is only used once the event is known to exist
        const [event, staffAssignment] = await Promise.all([
            Event_1.Event.findById(eventId),
            actor.role === User_1.Role.SYSTEM_USER ? SystemUserAssignment_1.SystemUserAssignment.findOne({ userId: actor.userId, eventId }) : Promise.resolve(null),
        ]);
        if (!event) {
            throw new Error('EVENT_NOT_FOUND');
        }
        let assignment = null;
        if (actor.role === User_1.Role.ADMIN) {
            return { event, assignment: null };
        }
        if (actor.role === User_1.Role.ORGANIZER) {
            if (event.organizerId.toString() !== actor.userId) {
                throw new Error('FORBIDDEN');
            }
            return { event, assignment: null };
        }
        if (actor.role === User_1.Role.SYSTEM_USER) {
            assignment = staffAssignment;
            if (!assignment) {
                throw new Error('STAFF_EVENT_FORBIDDEN');
            }
            return { event, assignment };
        }
        throw new Error('FORBIDDEN');
    },
    async validateStaffSessionAccess(actor, assignment, sessionId) {
        if (actor.role === User_1.Role.SYSTEM_USER && assignment) {
            if (assignment.sessionIds && assignment.sessionIds.length > 0) {
                const hasSession = assignment.sessionIds.some((id) => id.toString() === sessionId);
                if (!hasSession) {
                    throw new Error('STAFF_SESSION_FORBIDDEN');
                }
            }
        }
    },
    async validateInviteeEligibility(invitee, event) {
        if (event.rsvp && event.rsvp.enabled) {
            if (invitee.rsvpStatus === Invitee_1.RsvpStatus.DECLINED && !event.rsvp.allowDeclined) {
                throw new Error('RSVP_DECLINED');
            }
            if (invitee.rsvpStatus === Invitee_1.RsvpStatus.PENDING && !event.rsvp.allowNotResponded && !event.rsvp.allowAllInvited) {
                throw new Error('RSVP_PENDING');
            }
        }
    },
    async validateSessionAndRules(invitee, eventId, sessionId, now = clock_1.clock.now(), event) {
        const session = await Session_1.Session.findOne({ _id: sessionId, eventId });
        if (!session) {
            throw new Error('SESSION_NOT_FOUND');
        }
        // Nobody is checked in to a session before it starts or after it ends (on top of the event's own window)
        const own = (0, admissionWindow_1.sessionAdmission)(session, event);
        if (own) {
            const state = (0, admissionWindow_1.admissionState)(own, now);
            if (state === 'NOT_OPEN')
                throw new AdmissionError('SESSION_NOT_OPEN', own.opensAt, own.closesAt);
            if (state === 'CLOSED')
                throw new AdmissionError('SESSION_CLOSED', own.opensAt, own.closesAt);
        }
        // Invitee session permissions (sessions that keep another session's invitees use that list)
        if (!(0, sessionAccess_1.inviteeAllowedInSession)(invitee, session)) {
            throw new Error('INVITEE_SESSION_DENIED');
        }
        // A pass admits as many people as its "No of Guests", in each session, whatever the session's access control. Further people are
        // counted by the caller on the same attendance record, never as a second record.
        const existingSessionCheckIn = await checkIn_repository_1.checkInRepository.findByInviteeAndSession(invitee._id.toString(), sessionId);
        if (existingSessionCheckIn && session.accessControl !== Session_1.AccessControl.NO_RESTRICTION && admittedOn(existingSessionCheckIn) >= (0, guestCount_1.guestLimit)(invitee)) {
            throw guestLimitReached('ONLY_ONCE_VIOLATION', invitee, existingSessionCheckIn);
        }
        // "Consider access session validation on other session access" is configured on the primary
        // (first) session: when enabled, guests must have checked in to it before entering other sessions.
        const primary = await Session_1.Session.findOne({ eventId }).sort({ _id: 1 });
        if (primary && String(primary._id) !== String(session._id) && primary.validateAgainstOtherSessions) {
            const primaryCheckIn = await checkIn_repository_1.checkInRepository.findByInviteeAndSession(invitee._id.toString(), String(primary._id));
            if (!primaryCheckIn) {
                throw new Error('PRIMARY_SESSION_CHECKIN_REQUIRED');
            }
        }
        return Object.assign(session, { _existingCheckIn: existingSessionCheckIn });
    },
    /** One more person of the same invitation: counted on the existing record, never beyond the pass's number of guests */
    async admitAnother(args) {
        const { actor, event, existing, invitee, session, now, qr, full, unlimited } = args;
        const limit = (0, guestCount_1.guestLimit)(invitee);
        // the limit is part of the update's condition, so scans racing each other can never admit one person too many
        const write = (tx) => CheckIn_1.CheckIn.findOneAndUpdate({ _id: existing._id, ...(unlimited ? {} : { $expr: { $lt: [{ $ifNull: ['$scanCount', 1] }, limit] } }) }, [{ $set: { scanCount: { $add: [{ $ifNull: ['$scanCount', 1] }, 1] }, lastScanAt: now } }], { returnDocument: 'after', updatePipeline: true, session: tx }).exec();
        const updated = await (0, transactions_1.supportsTransactions)() ? await admissions.add(String(event._id), { event, now, qr, write }) : await this.gated(event, now, qr, {
            write,
            undo: async (written) => { if (written)
                await CheckIn_1.CheckIn.updateOne({ _id: existing._id }, { $inc: { scanCount: -1 } }); }
        });
        if (!updated)
            throw guestLimitReached(full, invitee, await CheckIn_1.CheckIn.findById(existing._id) ?? existing);
        this.announceArrival(actor, event);
        return { ...this.formatCheckInResponse(updated, invitee, session), reEntry: true };
    },
    formatCheckInResponse(checkIn, invitee, session) {
        return {
            _id: checkIn._id,
            eventId: checkIn.eventId,
            checkInMethod: checkIn.checkInMethod,
            checkInAt: checkIn.checkInAt,
            checkedInBy: checkIn.checkedInBy,
            invitee: {
                _id: invitee._id,
                name: invitee.name,
                email: invitee.email,
                mobile: invitee.mobile,
                dietaryPreference: invitee.dietaryPreference,
                rsvpStatus: invitee.rsvpStatus,
                guestCount: (0, guestCount_1.guestLimit)(invitee)
            },
            // how many of the pass's people have entered here, and how many may still
            admitted: admittedOn(checkIn),
            scanCount: admittedOn(checkIn),
            guestCount: (0, guestCount_1.guestLimit)(invitee),
            remaining: Math.max(0, (0, guestCount_1.guestLimit)(invitee) - admittedOn(checkIn)),
            session: session ? {
                _id: session._id,
                name: session.name,
                schedule: session.schedule
            } : null
        };
    }
};
