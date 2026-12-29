"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.inviteeService = exports.IMPORT_SET_SIZE = exports.MAX_IMPORT_ROWS = void 0;
const sessionSharing_1 = require("./sessionSharing");
const sessionAccess_1 = require("../utils/sessionAccess");
const columnMeaning_1 = require("../utils/columnMeaning");
const Invitation_1 = require("../models/Invitation");
const credentialPolicy_1 = require("../utils/credentialPolicy");
const invitee_repository_1 = require("../repositories/invitee.repository");
const Invitee_1 = require("../models/Invitee");
const Event_1 = require("../models/Event");
const Session_1 = require("../models/Session");
const mongoose_1 = __importDefault(require("mongoose"));
const xlsx = __importStar(require("xlsx"));
const cardInfo_1 = require("../utils/cardInfo");
const importSlots_1 = require("../utils/importSlots");
const saveGuests_1 = require("../utils/saveGuests");
const foodType_1 = require("../utils/foodType");
const eventAccess_1 = require("../utils/eventAccess");
const Session_2 = require("../models/Session");
const Invitee_2 = require("../models/Invitee");
const whatsapp_service_1 = require("./whatsapp.service");
const InviteeSet_1 = require("../models/InviteeSet");
const inviteeSet_service_1 = require("./inviteeSet.service");
const auditLog_service_1 = require("./auditLog.service");
const CredentialEvent_1 = require("../models/CredentialEvent");
const guestCount_1 = require("../utils/guestCount");
const eventLifecycle_1 = require("../utils/eventLifecycle");
const spreadsheetGuard_1 = require("../utils/spreadsheetGuard");
const guestContact_1 = require("../utils/guestContact");
// The only guest fields a request can write. Delivery, credential, archive and list fields change through their own workflows;
// the food choice belongs to the guest (invitation page).
const GUEST_DETAIL_FIELDS = ['name', 'email', 'mobile', 'companyName', 'company', 'professionalIdentity', 'secondaryIdentity', 'foodType', 'guestCount', 'sessionAccess'];
const pickGuestDetails = (data, extra = []) => {
    const out = {};
    for (const key of [...GUEST_DETAIL_FIELDS, ...extra])
        if (data?.[key] !== undefined)
            out[key] = data[key];
    return out;
};
/** A guest's session list may only name sessions of the guest's own event. */
async function assertSessionsOfEvent(eventId, sessionAccess) {
    if (!Array.isArray(sessionAccess) || sessionAccess.length === 0)
        return;
    const ids = [...new Set(sessionAccess.map((a) => String(a?.sessionId)))];
    const invalid = () => ({ statusCode: 400, message: 'One or more sessions are invalid or belong to a different event' });
    if (ids.some((id) => !mongoose_1.default.Types.ObjectId.isValid(id)))
        throw invalid();
    if ((await Session_1.Session.countDocuments({ _id: { $in: ids }, eventId: eventId })) !== ids.length)
        throw invalid();
}
// Upper bound for one spreadsheet import (header row excluded)
/** Most guests one Excel upload can hold. More than this is arranged with us (the contact page), not uploaded in parts. */
exports.MAX_IMPORT_ROWS = 5000;
/** An upload is stored as lists of at most this many guests each: 1200 guests become three lists (500, 500, 200). */
exports.IMPORT_SET_SIZE = 500;
/** One identity per phone number regardless of formatting or a missing +91 (same normalisation WhatsApp uses). */
const mobileIdentity = (mobile) => whatsapp_service_1.whatsappService.normalizePhoneNumber(mobile);
/** Adds each guest's CURRENT access-pass status (separate from delivery and RSVP) and, when revoked, the reason category. */
function withCredential(invitees, event) {
    const now = new Date();
    return invitees.map((i) => {
        const plain = typeof i.toObject === 'function' ? i.toObject() : { ...i };
        const c = (0, credentialPolicy_1.credentialStatus)(plain, event, now);
        // the secrets' hashes and ciphers never leave the server: the client gets the derived status only
        for (const k of ['qrTokenHash', 'qrTokenCipher', 'invitationTokenHash', 'invitationTokenCipher', 'mobileKey', 'sendClaimAt'])
            delete plain[k];
        return { ...plain, credentialStatus: c.status, credentialStatusReason: c.reason, credentialRevocation: plain.credentialRevocation ? { category: plain.credentialRevocation.category, at: plain.credentialRevocation.at } : null };
    });
}
exports.inviteeService = {
    async createInvitee(eventId, organizerId, data, role) {
        return (0, inviteeSet_service_1.withEventLock)(eventId, () => exports.inviteeService.createInviteeNow(eventId, organizerId, data, role));
    },
    async createInviteeNow(eventId, organizerId, data, role) {
        const event = await (0, eventAccess_1.findManageableEvent)(eventId, organizerId, role);
        if (!event) {
            throw new Error('EVENT_NOT_FOUND');
        }
        if ((0, guestContact_1.hasNoContact)(data) && !(0, guestContact_1.contactOptional)(event))
            throw { statusCode: 400, message: guestContact_1.CONTACT_REQUIRED };
        (0, eventLifecycle_1.assertEventOpenForChanges)(event);
        await assertSessionsOfEvent(eventId, data.sessionAccess);
        // Check duplicates. A guest with no email or mobile (print-only events) is recognised by name and card details instead.
        let duplicates = await invitee_repository_1.inviteeRepository.findByEmailOrMobile(eventId, data.email, data.mobile);
        if ((0, guestContact_1.hasNoContact)(data)) {
            const same = new guestContact_1.NameOnlyGuests(await Invitee_1.Invitee.find({ eventId, ...guestContact_1.NO_CONTACT_FILTER })).find(data);
            duplicates = same ? [same] : [];
        }
        if (duplicates.length > 0) {
            // The same person may be in several sessions: asking for a session they are not in yet adds that session to them (still one guest,
            // so the event total does not change). The same session again, or an all-sessions guest, is a real duplicate.
            const asked = (data.sessionAccess || []).filter((a) => a && a.allowed !== false).map((a) => String(a.sessionId));
            const dup = duplicates.length === 1 ? duplicates[0] : null;
            const rules = dup?.sessionAccess || [];
            const sameContact = !!dup
                && (!data.email || !dup.email || String(data.email).trim().toLowerCase() === String(dup.email).trim().toLowerCase())
                && (!data.mobile || !dup.mobile || mobileIdentity(data.mobile) === mobileIdentity(dup.mobile));
            const missing = sameContact && rules.length > 0 ? asked.filter((id) => !rules.some((r) => String(r.sessionId) === id && r.allowed !== false)) : [];
            if (!missing.length)
                throw new Error('DUPLICATE_INVITEE');
            const merged = (0, sessionAccess_1.mergeSessionAccess)(rules, missing.map((sessionId) => ({ sessionId, allowed: true })), []).map((sa) => ({ sessionId: new mongoose_1.default.Types.ObjectId(sa.sessionId), allowed: sa.allowed }));
            const updated = await invitee_repository_1.inviteeRepository.update(String(dup._id), { sessionAccess: merged });
            if (!updated)
                throw new Error('UPDATE_FAILED');
            return updated;
        }
        const companyVal = data.companyName || data.company;
        // The food choice is the guest's own, made on the invitation page; nothing typed in by an organizer can pre-empt or contradict it
        const details = pickGuestDetails(data);
        const inviteeData = {
            ...details,
            companyName: companyVal,
            company: companyVal,
            eventId: new mongoose_1.default.Types.ObjectId(eventId)
        };
        return await invitee_repository_1.inviteeRepository.create(inviteeData);
    },
    async getInvitees(eventId, organizerId, options = {}, role) {
        const event = await (0, eventAccess_1.findManageableEvent)(eventId, organizerId, role);
        if (!event) {
            throw new Error('EVENT_NOT_FOUND');
        }
        const page = options.page || 1;
        const limit = options.limit || 10;
        const skip = (page - 1) * limit;
        const filter = {};
        if (options.rsvpStatus)
            filter.rsvpStatus = options.rsvpStatus;
        if (options.invitationStatus)
            filter.invitationStatus = options.invitationStatus;
        const andConditions = [];
        if (options.inviteeSet === 'MANUAL')
            filter.inviteeSetId = null;
        else if (options.inviteeSet) {
            // everyone in the list, also those whose record an earlier list holds
            const listId = new mongoose_1.default.Types.ObjectId(options.inviteeSet);
            const list = await InviteeSet_1.InviteeSet.findOne({ _id: listId, eventId }).select('memberIds').lean();
            andConditions.push((0, inviteeSet_service_1.listFilter)({ _id: listId, memberIds: list?.memberIds }));
        }
        if (options.sessionAccessId) {
            andConditions.push({
                $or: [
                    { sessionAccess: { $exists: false } },
                    { sessionAccess: { $size: 0 } },
                    { sessionAccess: { $elemMatch: { sessionId: options.sessionAccessId, allowed: true } } },
                ],
            });
        }
        // Check-in scoped to one session (the door scanner): only the guests who can attend that session are in the list and its totals. A guest who is
        // not invited to it can never be checked in there, so they must not be counted as "pending" for it.
        if (options.sessionId && mongoose_1.default.Types.ObjectId.isValid(options.sessionId)) {
            const scoped = await Session_1.Session.findOne({ _id: options.sessionId, eventId });
            if (scoped)
                andConditions.push((0, sessionAccess_1.inviteesAllowedFilter)(scoped));
        }
        if (options.invitation === 'SENT' || options.invitation === 'NOT_SENT') {
            // dispatch records, not "exists in the database": a guest counts as invited only if an invitation was actually delivered
            const sentIds = await Invitation_1.Invitation.find({ eventId, status: Invitation_1.InvitationDeliveryStatus.SENT }).distinct('inviteeId');
            andConditions.push({ _id: options.invitation === 'SENT' ? { $in: sentIds } : { $nin: sentIds } });
        }
        if (options.cards)
            andConditions.push({ cardDownloadedAt: options.cards === 'DOWNLOADED' ? { $ne: null } : null });
        if (options.food) {
            const { title, value } = options.food;
            const safe = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            andConditions.push({
                $or: [
                    { dietarySelections: { $elemMatch: { title, value } } },
                    // answers saved before the choices were stored one by one: "Title: value · Title: value", or just the value for a single question
                    { 'dietarySelections.title': { $ne: title }, dietaryPreference: { $regex: `(^| · )${safe(title)}: ${safe(value)}($| · )` } },
                    { 'dietarySelections.title': { $ne: title }, dietaryPreference: value },
                ],
            });
        }
        if (options.search) {
            const escaped = options.search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            const pattern = { $regex: escaped, $options: 'i' };
            // a phone number matches however it is typed ("+91 98000 00012", "98000-00012"): compare digits with the stored number and its +91 form
            const digits = /[a-z@]/i.test(options.search) ? '' : options.search.replace(/\D/g, '');
            const byDigits = digits.length >= 4 ? [{ mobile: { $regex: digits } }, { mobileKey: { $regex: digits } }] : [];
            andConditions.push({
                $or: [{ name: pattern }, { email: pattern }, { mobile: pattern }, ...byDigits],
            });
        }
        if (andConditions.length > 0) {
            filter.$and = andConditions;
        }
        // Only pay for the check-in join when the caller actually needs check-in
        // status (e.g. the check-in scanner's All/Checked-in/Pending filter) —
        // every other list screen keeps the plain, cheaper query path.
        if (options.checkInStatus || options.sessionId) {
            const { invitees, total } = await invitee_repository_1.inviteeRepository.findByEventIdWithCheckInStatus(eventId, {
                filter,
                sessionId: options.sessionId,
                checkInStatus: options.checkInStatus,
                sort: { createdAt: -1, _id: -1 },
                skip,
                limit,
            });
            return { invitees: withCredential(invitees, event), total };
        }
        // The page and the total are independent reads: run them together instead of one after the other
        const [invitees, total] = await Promise.all([
            invitee_repository_1.inviteeRepository.findByEventId(eventId, {
                filter,
                sort: { createdAt: -1, _id: -1 },
                skip,
                limit
            }),
            invitee_repository_1.inviteeRepository.countByEventId(eventId, filter),
        ]);
        return { invitees: withCredential(invitees, event), total };
    },
    async getInviteeById(inviteeId, organizerId) {
        const invitee = await invitee_repository_1.inviteeRepository.findById(inviteeId);
        if (!invitee) {
            throw new Error('INVITEE_NOT_FOUND');
        }
        const event = await (0, eventAccess_1.findManageableEvent)(invitee.eventId.toString(), organizerId);
        if (!event) {
            throw new Error('INVITEE_NOT_FOUND');
        }
        return invitee;
    },
    async assertGuestEventOpen(invitee) {
        const event = await Event_1.Event.findById(invitee.eventId);
        if (event)
            (0, eventLifecycle_1.assertEventOpenForChanges)(event);
    },
    /** True when this guest came from an uploaded list that an invitation was sent from, answered or attended (Locked). */
    async inLockedUploadedSet(invitee) {
        if (!invitee.inviteeSetId)
            return false; // guests added by hand are not part of an uploaded list
        const members = await Invitee_1.Invitee.find({ eventId: invitee.eventId, inviteeSetId: invitee.inviteeSetId }).select('invitationStatus rsvpStatus qrTokenHash inviteeSetId');
        return (0, inviteeSet_service_1.lockedSetKeys)(members, await (0, inviteeSet_service_1.loadActivity)(invitee.eventId, members)).size > 0;
    },
    async updateInvitee(inviteeId, organizerId, input) {
        const guest = await exports.inviteeService.getInviteeById(inviteeId, organizerId);
        return (0, inviteeSet_service_1.withEventLock)(String(guest.eventId), () => exports.inviteeService.updateInviteeNow(inviteeId, organizerId, input));
    },
    async updateInviteeNow(inviteeId, organizerId, input) {
        // The food choice belongs to the guest (invitation page): an organizer's edit cannot set or change it
        const data = pickGuestDetails(input, ['rsvpStatus']);
        const invitee = await this.getInviteeById(inviteeId, organizerId); // Ensures ownership
        await this.assertGuestEventOpen(invitee);
        await assertSessionsOfEvent(invitee.eventId, data.sessionAccess);
        // A guest's details can be corrected even after invitations went out from their list (a misspelt name or a wrong address
        // is fixed, not frozen). The pass already sent stays the same; the organizer re-sends it to reach a corrected address.
        // Previously refused for a Locked list:
        // const DETAIL_FIELDS = ['name', 'email', 'mobile', 'companyName', 'company', 'professionalIdentity', 'secondaryIdentity'] as const;
        // const changes = DETAIL_FIELDS.some((f) => (data as any)[f] !== undefined && String((data as any)[f] ?? '') !== String((invitee as any)[f] ?? ''));
        // if (changes && (await this.inLockedUploadedSet(invitee))) throw new Error('SET_LOCKED');
        // Check duplicates if email/mobile changed
        if ((data.email && data.email !== invitee.email) ||
            (data.mobile && data.mobile !== invitee.mobile)) {
            const emailToCheck = data.email || invitee.email;
            const mobileToCheck = data.mobile || invitee.mobile;
            const duplicates = await invitee_repository_1.inviteeRepository.findByEmailOrMobile(invitee.eventId.toString(), emailToCheck, mobileToCheck);
            const isDuplicate = duplicates.some(dup => dup._id.toString() !== inviteeId);
            if (isDuplicate) {
                throw new Error('DUPLICATE_INVITEE');
            }
        }
        const updated = await invitee_repository_1.inviteeRepository.update(inviteeId, data);
        if (!updated) {
            throw new Error('UPDATE_FAILED');
        }
        return updated;
    },
    async updateSessionAccess(inviteeId, organizerId, sessionAccess) {
        const guest = await exports.inviteeService.getInviteeById(inviteeId, organizerId);
        return (0, inviteeSet_service_1.withEventLock)(String(guest.eventId), () => exports.inviteeService.updateSessionAccessNow(inviteeId, organizerId, sessionAccess));
    },
    async updateSessionAccessNow(inviteeId, organizerId, sessionAccess) {
        const invitee = await this.getInviteeById(inviteeId, organizerId);
        await this.assertGuestEventOpen(invitee);
        const eventId = invitee.eventId.toString();
        // Verify all sessions belong to the event
        const sessionIds = sessionAccess.map(sa => sa.sessionId);
        const sessions = await Session_1.Session.find({ _id: { $in: sessionIds }, eventId });
        if (sessions.length !== sessionIds.length) {
            throw new Error('INVALID_SESSIONS');
        }
        // sessions not named in the request keep what the guest had
        const eventSessions = invitee.sessionAccess.length ? [] : await Session_1.Session.find({ eventId });
        const newSessionAccess = (0, sessionAccess_1.mergeSessionAccess)(invitee.sessionAccess, sessionAccess, eventSessions).map((sa) => ({
            sessionId: new mongoose_1.default.Types.ObjectId(sa.sessionId),
            allowed: sa.allowed
        }));
        const updated = await invitee_repository_1.inviteeRepository.update(inviteeId, { sessionAccess: newSessionAccess });
        if (!updated) {
            throw new Error('UPDATE_FAILED');
        }
        return updated;
    },
    async bulkUpdateSessionAccess(eventId, organizerId, inviteeIds, sessionAccess) {
        return (0, inviteeSet_service_1.withEventLock)(eventId, () => exports.inviteeService.bulkUpdateSessionAccessNow(eventId, organizerId, inviteeIds, sessionAccess));
    },
    async bulkUpdateSessionAccessNow(eventId, organizerId, inviteeIds, sessionAccess) {
        const event = await (0, eventAccess_1.findManageableEvent)(eventId, organizerId);
        if (!event) {
            throw new Error('EVENT_NOT_FOUND');
        }
        (0, eventLifecycle_1.assertEventOpenForChanges)(event);
        // Verify all invitees belong to event
        const invitees = await Invitee_1.Invitee.find({ _id: { $in: inviteeIds }, eventId });
        if (invitees.length !== inviteeIds.length) {
            throw new Error('INVALID_INVITEES');
        }
        // Verify all sessions belong to event
        const sessionIds = sessionAccess.map(sa => sa.sessionId);
        const sessions = await Session_1.Session.find({ _id: { $in: sessionIds }, eventId });
        if (sessions.length !== sessionIds.length) {
            throw new Error('INVALID_SESSIONS');
        }
        // Only the sessions named change, guest by guest: the request is about those sessions and no others
        const eventSessions = await Session_1.Session.find({ eventId });
        await invitee_repository_1.inviteeRepository.bulkUpdateSessionAccess(invitees.map((g) => ({
            id: String(g._id),
            sessionAccess: (0, sessionAccess_1.mergeSessionAccess)(g.sessionAccess, sessionAccess, eventSessions).map((sa) => ({
                sessionId: new mongoose_1.default.Types.ObjectId(sa.sessionId),
                allowed: sa.allowed
            }))
        })));
        return { success: true, updatedCount: invitees.length };
    },
    /**
     * Takes guests out of ONE session, leaving them in every other session they can attend. Sessions that share a guest list ("keep the same
     * invitees as") stop sharing first, each keeping its own copy, so the change stays in the chosen session. A guest who can attend no
     * other session is not touched here: they are reported (`onlyThisSession`), for the caller to delete from the guest list.
     */
    async removeFromSession(eventId, actor, sessionId, inviteeIds) {
        const event = await (0, eventAccess_1.findManageableEvent)(eventId, actor.userId, actor.role);
        if (!event)
            throw new Error('EVENT_NOT_FOUND');
        (0, eventLifecycle_1.assertEventOpenForChanges)(event);
        return (0, inviteeSet_service_1.withEventLock)(eventId, async () => {
            const sessions = await Session_1.Session.find({ eventId });
            const target = sessions.find((s) => String(s._id) === sessionId);
            if (!target)
                throw new Error('INVALID_SESSIONS');
            const ids = [...new Set(inviteeIds)];
            const guests = await Invitee_1.Invitee.find({ _id: { $in: ids }, eventId });
            if (guests.length !== ids.length)
                throw new Error('INVALID_INVITEES');
            const attends = (g) => sessions.filter((s) => (0, sessionAccess_1.inviteeAllowedInSession)(g, s)).map((s) => String(s._id));
            const movers = [], onlyThisSession = [];
            let notInSession = 0;
            for (const g of guests) {
                const allowed = attends(g);
                if (!allowed.includes(sessionId))
                    notInSession++;
                else if (allowed.length === 1)
                    onlyThisSession.push(String(g._id));
                else
                    movers.push(String(g._id));
            }
            if (movers.length === 0)
                return { removed: 0, onlyThisSession, notInSession };
            await (0, sessionSharing_1.stopSharingList)(event._id, target, sessions);
            const after = await Session_1.Session.find({ eventId });
            for (const g of await Invitee_1.Invitee.find({ _id: { $in: movers }, eventId })) {
                // a guest with no written rules attends every session: their rules are written out, without this one
                const rules = g.sessionAccess.length
                    ? g.sessionAccess.map((a) => ({ sessionId: a.sessionId, allowed: a.allowed }))
                    : after.filter((s) => s.inviteeSource !== Session_2.InviteeSource.COPY_SESSION).map((s) => ({ sessionId: s._id, allowed: true }));
                const next = [...rules.filter((a) => String(a.sessionId) !== sessionId), { sessionId: target._id, allowed: false }];
                await Invitee_1.Invitee.updateOne({ _id: g._id }, { $set: { sessionAccess: next } });
            }
            await inviteeSet_service_1.inviteeSetService.leaveSessionLists(actor, eventId, sessionId, movers);
            return { removed: movers.length, onlyThisSession, notInSession };
        });
    },
    async deleteInvitee(inviteeId, organizerId, actorRole = 'ORGANIZER') {
        const guest = await exports.inviteeService.getInviteeById(inviteeId, organizerId);
        return (0, inviteeSet_service_1.withEventLock)(String(guest.eventId), () => exports.inviteeService.deleteInviteeNow(inviteeId, organizerId, actorRole));
    },
    async deleteInviteeNow(inviteeId, organizerId, actorRole = 'ORGANIZER') {
        const invitee = await this.getInviteeById(inviteeId, organizerId);
        await this.assertGuestEventOpen(invitee);
        // A guest nothing has happened to, in an open or hand-made list, is simply deleted. Anyone who was invited, answered,
        // attended, or sits in a list invitations were sent from is removed from the guest list WITHOUT erasing their history:
        // they are set aside (see Uploaded Lists > Set-aside guests, where they can be restored), and a pass they were sent is
        // withdrawn, so its QR no longer admits them. No message is sent to the guest.
        const a = (await (0, inviteeSet_service_1.loadActivity)(invitee.eventId, [invitee])).get(String(invitee._id));
        if ((await this.inLockedUploadedSet(invitee)) || !(0, inviteeSet_service_1.neverAttempted)(a)) {
            const now = new Date();
            const actor = mongoose_1.default.Types.ObjectId.isValid(organizerId) ? new mongoose_1.default.Types.ObjectId(organizerId) : null;
            const event = await Event_1.Event.findById(invitee.eventId).select('organizerId').lean();
            const passOut = !!invitee.qrTokenHash && !invitee.credentialRevokedAt;
            const removed = await Invitee_1.Invitee.findOneAndUpdate({ _id: invitee._id, archivedAt: null }, {
                $set: {
                    archivedAt: now, archivedReason: 'REMOVED_BY_ORGANIZER', archivedBy: actor, archivedByRole: actorRole,
                    ...(passOut ? { credentialRevokedAt: now, credentialRevocation: { category: 'ACCESS_WITHDRAWN', note: 'Removed from the guest list', by: actor, at: now } } : {})
                }
            }, { returnDocument: 'after' });
            if (!removed)
                throw new Error('DELETE_FAILED');
            if (passOut) {
                await CredentialEvent_1.CredentialEvent.create({
                    eventId: invitee.eventId, inviteeId: invitee._id, organizerId: event?.organizerId || actor, type: 'REVOKED', version: invitee.credentialVersion || 1,
                    source: 'REVOKE', credentialId: invitee.credentialId, reasonCategory: 'ACCESS_WITHDRAWN', note: 'Removed from the guest list', actorId: actor, actorRole, tokenHash: invitee.qrTokenHash
                });
            }
            await auditLog_service_1.auditLogService.record({
                actorId: organizerId, actorRole, eventId: String(invitee.eventId), organizerId: event?.organizerId, entityType: 'Invitee', entityId: String(invitee._id),
                action: 'INVITEE_REMOVED', description: passOut ? 'Guest removed from the list; their pass was withdrawn and their history kept' : 'Guest removed from the list; their history kept',
                metadata: { passWithdrawn: passOut }
            });
            await inviteeSet_service_1.inviteeSetService.afterGuestRemoved(invitee.inviteeSetId, organizerId);
            return Object.assign(removed, { removedWithHistory: true });
        }
        const deleted = await invitee_repository_1.inviteeRepository.delete(inviteeId);
        if (!deleted) {
            throw new Error('DELETE_FAILED');
        }
        await inviteeSet_service_1.inviteeSetService.afterGuestRemoved(invitee.inviteeSetId, organizerId);
        return deleted;
    },
    // Imports an invitee sheet. The latest upload is authoritative for the not-yet-invited ("staged")
    // list: staged invitees missing from the new file are dropped (event-wide upload) or lose access to
    /**
     * Processes Excel import for an event or session.
     *
     * Product Staging vs History Preservation Rule:
     * - Unsent / Staging Data: Invitee records that are still PENDING (not yet sent an invitation pass)
     *   and have no check-in logs are replaced by a new Excel upload if omitted from the new file.
     * - Historical Data Preservation: Guests with active delivery history (SENT, FAILED), RSVP responses
     *   (ACCEPTED, DECLINED), or recorded Check-Ins are NEVER deleted or reset. Their contact details
     *   and session access are safely updated/expanded without wiping their invitation or check-in state.
     */
    async processExcelImport(eventId, organizerId, fileBuffer, options = {}) {
        // one import (or restore) per event at a time: the duplicate checks read the list and then write to it
        // (the turn is taken inside the event's own queue, so uploads waiting for the same event do not hold a place others could use)
        return (0, inviteeSet_service_1.withEventLock)(eventId, () => importSlots_1.importSlots.run(fileBuffer.length, () => exports.inviteeService.runExcelImport(eventId, organizerId, fileBuffer, options)));
    },
    async runExcelImport(eventId, organizerId, fileBuffer, options = {}) {
        const mode = options.mode === InviteeSet_1.ImportMode.APPEND ? InviteeSet_1.ImportMode.APPEND : InviteeSet_1.ImportMode.REPLACE;
        // A dry run works out exactly what the import would do, from the same checks, and writes nothing
        const dryRun = options.dryRun === true;
        const event = await (0, eventAccess_1.findManageableEvent)(eventId, organizerId, options.role);
        if (!event) {
            throw new Error('EVENT_NOT_FOUND');
        }
        (0, eventLifecycle_1.assertEventOpenForChanges)(event);
        const eventSessions = await Session_1.Session.find({ eventId });
        let targetSession;
        if (options.sessionId) {
            targetSession = eventSessions.find((s) => String(s._id) === options.sessionId);
            if (!targetSession)
                throw { statusCode: 400, message: 'The session does not belong to this event' };
            if (targetSession.inviteeSource === Session_2.InviteeSource.COPY_SESSION) {
                throw { statusCode: 400, message: `"${targetSession.name}" keeps the same invitees as another session; upload the list to that session instead` };
            }
        }
        (0, spreadsheetGuard_1.assertSafeWorkbook)(fileBuffer);
        let workbook;
        try {
            // sheetRows bounds how much of a sheet is materialised; only cell values are needed, so nothing else is parsed
            workbook = xlsx.read(fileBuffer, { type: 'buffer', sheetRows: exports.MAX_IMPORT_ROWS + 2, cellFormula: false, cellHTML: false, cellStyles: false, bookVBA: false });
        }
        catch {
            throw { statusCode: 400, message: 'The file could not be read as an Excel sheet' };
        }
        const sheet = workbook.Sheets[workbook.SheetNames[0]];
        const rowsRaw = (sheet ? xlsx.utils.sheet_to_json(sheet, { header: 1 }) : []) || [];
        // Formula errors and stringified objects are treated as empty cells
        const cleanCellValue = (val) => {
            if (val === null || val === undefined)
                return '';
            const str = String(val).trim();
            if (!str)
                return '';
            const formulaErrors = ['#VALUE!', '#N/A', '#REF!', '#DIV/0!', '#NAME?', '#NUM!', '#NULL!', '[OBJECT OBJECT]'];
            if (formulaErrors.some(err => str.toUpperCase().includes(err)))
                return '';
            return str;
        };
        const isValidEmailFormat = (v) => /^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/.test(v);
        const isValidMobileFormat = (v) => {
            const digits = v.replace(/\D/g, '');
            return digits.length >= 7 && digits.length <= 15;
        };
        if (rowsRaw.length > exports.MAX_IMPORT_ROWS + 1) {
            throw { statusCode: 413, code: 'IMPORT_TOO_LARGE', limit: exports.MAX_IMPORT_ROWS, message: `One upload can hold up to ${exports.MAX_IMPORT_ROWS.toLocaleString('en-IN')} invitees. For a larger guest list, please contact us and we will help you set it up.` };
        }
        const nonBlankRows = rowsRaw.filter(r => Array.isArray(r) && r.some(cell => cleanCellValue(cell) !== ''));
        const results = {
            totalRows: 0,
            imported: 0,
            updated: 0,
            removed: 0,
            // never-invited guests of an earlier list that this upload replaced: archived, not deleted
            archived: 0,
            // guests in lists that were already sent (kept whole); rows that matched them are not imported again
            alreadyInvited: 0,
            // guests of earlier lists with a failed or unresolved delivery: always kept, never set aside
            failedKept: 0,
            unknownKept: 0,
            preservedSets: 0,
            setId: null,
            /** every list this upload made (a large file is split into lists of at most 500 guests) */
            setIds: [],
            setsToCreate: 0,
            mode,
            rejected: 0,
            duplicateCount: 0,
            errors: [],
            // Rows that matched an existing guest whose details differ: the existing details were kept
            notices: []
        };
        if (nonBlankRows.length === 0) {
            throw { statusCode: 400, message: 'The sheet has no invitee rows' };
        }
        // Header matching (same rules as the frontend preview in utils/inviteeSheet.ts)
        const wanted = (0, cardInfo_1.wantedGuestDetails)(event.cardInfo, event.cardDisplay);
        const usesFood = await (0, foodType_1.eventPrintsFood)(event);
        let nameColIdx = -1, emailColIdx = -1, mobileColIdx = -1, companyColIdx = -1, identityColIdx = -1, secondIdentityColIdx = -1, guestsColIdx = -1, foodColIdx = -1;
        let looseName = -1, looseEmail = -1, looseMobile = -1;
        const sessionColMap = new Map();
        const firstRowCols = nonBlankRows[0].map((c) => cleanCellValue(c).toLowerCase());
        const isHeaderPresent = firstRowCols.some((col) => (usesFood && (0, foodType_1.isFoodHeader)(col)) || col.includes('name') || col.includes('email') || col.includes('mobile') || col.includes('phone') || col.includes('company') || (0, columnMeaning_1.meaningsOf)(col).length > 0 || (0, guestCount_1.isGuestCountHeader)(col));
        if (isHeaderPresent) {
            firstRowCols.forEach((colStr, colIdx) => {
                if (!colStr)
                    return;
                const customIdentity = String(event.cardInfo?.identityLabel || '').trim().toLowerCase();
                const customSecond = String(event.cardInfo?.secondaryIdentityLabel || '').trim().toLowerCase();
                // checked first: "No of Guests" would otherwise be read as the guest's name
                if ((0, guestCount_1.isGuestCountHeader)(colStr)) {
                    if (guestsColIdx === -1)
                        guestsColIdx = colIdx;
                    return;
                }
                if (usesFood && (0, foodType_1.isFoodHeader)(colStr)) {
                    if (foodColIdx === -1)
                        foodColIdx = colIdx;
                    return;
                }
                if (colStr === 'second identity' || (customSecond && colStr === customSecond))
                    secondIdentityColIdx = colIdx;
                else if (colStr.includes('identity') || colStr.includes('designation') || (customIdentity && colStr === customIdentity))
                    identityColIdx = colIdx;
                // a heading is read by what it means: "Ph No", "Telephone" and "Contact no" are the mobile column, "Guest" the name column
                else if ((0, columnMeaning_1.meaningOf)(colStr) === 'mobile' && mobileColIdx === -1)
                    mobileColIdx = colIdx;
                else if ((0, columnMeaning_1.meaningOf)(colStr) === 'email' && emailColIdx === -1)
                    emailColIdx = colIdx;
                else if ((0, columnMeaning_1.meaningOf)(colStr) === 'name' && nameColIdx === -1)
                    nameColIdx = colIdx;
                else if (colStr.includes('company') || colStr.includes('organization') || colStr.includes('organisation'))
                    companyColIdx = colIdx;
                else if (colStr.includes('name')) {
                    if (looseName === -1)
                        looseName = colIdx;
                }
                else if (colStr.includes('email') || colStr.includes('mail')) {
                    if (looseEmail === -1)
                        looseEmail = colIdx;
                }
                else if (colStr.includes('mobile') || colStr.includes('phone') || colStr.includes('contact') || colStr.includes('whatsapp')) {
                    if (looseMobile === -1)
                        looseMobile = colIdx;
                }
                // Per-session Y/N columns only apply to event-wide uploads
                if (!targetSession) {
                    for (const session of eventSessions) {
                        if (session.inviteeSource !== Session_2.InviteeSource.COPY_SESSION && colStr === session.name.toLowerCase()) {
                            sessionColMap.set(colIdx, String(session._id));
                        }
                    }
                }
            });
            // a heading that only CONTAINS the word ("Club Name", "Emergency Contact") is a last resort: it never replaces the real column
            if (nameColIdx === -1)
                nameColIdx = looseName;
            if (emailColIdx === -1)
                emailColIdx = looseEmail;
            if (mobileColIdx === -1)
                mobileColIdx = looseMobile;
            // A card detail the event asks for may sit under a heading of the organizer's own (e.g. "Employee ID" or "Department"): the
            // columns nobody else claimed fill the asked-for primary / secondary slot in sheet order, so the card never prints a blank line
            const taken = new Set([nameColIdx, emailColIdx, mobileColIdx, companyColIdx, identityColIdx, secondIdentityColIdx, guestsColIdx, foodColIdx, ...sessionColMap.keys()]);
            const extras = firstRowCols.map((c, i) => (c && !taken.has(i) && !(0, guestCount_1.isGuestCountHeader)(c) ? i : -1)).filter((i) => i !== -1);
            for (const idx of extras) {
                if (wanted.identity && identityColIdx === -1)
                    identityColIdx = idx;
                else if (wanted.identity2 && secondIdentityColIdx === -1)
                    secondIdentityColIdx = idx;
            }
        }
        else {
            nameColIdx = 0;
            emailColIdx = 1;
            mobileColIdx = 2;
            companyColIdx = 3;
        }
        // Only what the event's settings ask for is taken from the file; any other column is ignored, not stored
        if (!wanted.company)
            companyColIdx = -1;
        if (!wanted.identity)
            identityColIdx = -1;
        if (!wanted.identity2)
            secondIdentityColIdx = -1;
        if (!usesFood)
            foodColIdx = -1;
        const dataRows = isHeaderPresent ? nonBlankRows.slice(1) : nonBlankRows;
        // A sheet with only its heading row has nothing to import. Refuse it before anything is read or written, so a Replace can never be
        // taken for "replace the list with nothing".
        // A row with no name, e-mail, mobile or guest count (only a serial number, say) holds no guest: it is not counted or reported
        const guestColumns = [nameColIdx, emailColIdx, mobileColIdx].some((i) => i !== -1) ? [nameColIdx, emailColIdx, mobileColIdx, guestsColIdx] : null;
        const holdsGuest = (row) => !guestColumns || guestColumns.some((i) => i !== -1 && cleanCellValue(row[i]) !== '');
        if (!dataRows.some(holdsGuest)) {
            throw { statusCode: 400, message: 'The sheet has a heading row but no invitee rows under it. Add at least one invitee and upload it again.' };
        }
        // How many people each pass admits is asked of every list: without the column nothing is imported
        if (guestsColIdx === -1) {
            throw { statusCode: 400, code: 'GUEST_COUNT_COLUMN_MISSING', message: `The sheet needs a "${guestCount_1.GUEST_COUNT_HEADER}" column (how many people each guest's pass admits, 1 to ${guestCount_1.MAX_GUESTS_PER_PASS}). Download the sample Excel and use its column names.` };
        }
        // the Rotary card prints each guest's food: its sheet needs the column too
        if (usesFood && foodColIdx === -1) {
            throw { statusCode: 400, code: 'FOOD_COLUMN_MISSING', message: `The sheet needs a "${foodType_1.FOOD_HEADER}" column (Veg, Non-Veg or None for each guest): the card prints it. Download the sample Excel and use its column names.` };
        }
        results.totalRows = dataRows.filter(holdsGuest).length;
        const cell = (row, idx) => (idx !== -1 && row[idx] !== undefined ? cleanCellValue(row[idx]) : '');
        const existingInvitees = await Invitee_1.Invitee.find({ eventId });
        // What has really happened to each guest: delivery records, access passes, RSVPs and check-ins, not only the guest row
        const activity = await (0, inviteeSet_service_1.loadActivity)(eventId, existingInvitees);
        const hasHistory = (inv) => !(0, inviteeSet_service_1.neverAttempted)(activity.get(String(inv._id)));
        // Lists an invitation has been dispatched from (or answered, or attended): kept whole, whatever the new file contains
        const lockedSets = (0, inviteeSet_service_1.lockedSetKeys)(existingInvitees, activity);
        const inLockedSet = (inv) => lockedSets.has((0, inviteeSet_service_1.setKeyOf)(inv));
        const byEmail = new Map();
        const byMobile = new Map();
        for (const inv of existingInvitees) {
            if (inv.email)
                byEmail.set(inv.email.toLowerCase(), inv);
            if (inv.mobile)
                byMobile.set(mobileIdentity(inv.mobile), inv);
        }
        // print-only events: guests listed with no email or mobile (null on every other event, where one of the two is required)
        const nameOnly = (0, guestContact_1.contactOptional)(event) ? new guestContact_1.NameOnlyGuests(existingInvitees) : null;
        const ownSessionIds = eventSessions.filter((s) => s.inviteeSource !== Session_2.InviteeSource.COPY_SESSION).map((s) => String(s._id));
        const matchedIds = new Set();
        const seenEmails = new Set();
        const seenMobiles = new Set();
        const toInsert = [];
        // A session's list holds everyone in its file, also people the event already had (they are not copied, the list shares them)
        const sessionOwnLists = targetSession ? await InviteeSet_1.InviteeSet.find({ eventId, sessionId: targetSession._id, removedAt: null }).lean() : [];
        const ownListIds = new Set(sessionOwnLists.map((l) => String(l._id)));
        const ownListMembers = new Set(sessionOwnLists.flatMap((l) => (l.memberIds || []).map(String)));
        const inSessionLists = (inv) => ownListIds.has((0, inviteeSet_service_1.setKeyOf)(inv)) || ownListMembers.has(String(inv._id));
        const shared = [];
        // guests already on the event whose details or access this file changes: written together once every row has been read
        const changedGuests = [];
        for (let i = 0; i < dataRows.length; i++) {
            const row = dataRows[i];
            if (!holdsGuest(row))
                continue;
            const rowNum = i + (isHeaderPresent ? 2 : 1);
            const name = cell(row, nameColIdx);
            const email = cell(row, emailColIdx).toLowerCase();
            const mobile = cell(row, mobileColIdx);
            const company = cell(row, companyColIdx);
            const professionalIdentity = cell(row, identityColIdx).slice(0, 100);
            const secondaryIdentity = cell(row, secondIdentityColIdx).slice(0, 100);
            const foodText = cell(row, foodColIdx);
            const food = usesFood ? (0, foodType_1.parseFoodType)(foodText) : null;
            if (usesFood && !food) {
                results.rejected++;
                results.errors.push({ row: rowNum, error: foodText ? `Invalid ${foodType_1.FOOD_HEADER} '${foodText}' (write Veg, Non-Veg or None)` : `${foodType_1.FOOD_HEADER} is required (Veg, Non-Veg or None)` });
                continue;
            }
            if (!name) {
                results.rejected++;
                results.errors.push({ row: rowNum, error: 'Name is required' });
                continue;
            }
            if (name.length < 2 || name.length > 100) {
                results.rejected++;
                results.errors.push({ row: rowNum, error: `Invalid name '${name}' (must be 2-100 characters)` });
                continue;
            }
            if (email && !isValidEmailFormat(email)) {
                results.rejected++;
                results.errors.push({ row: rowNum, error: `Invalid email format '${email}'` });
                continue;
            }
            if (mobile && !isValidMobileFormat(mobile)) {
                results.rejected++;
                results.errors.push({ row: rowNum, error: `Invalid mobile number '${mobile}' (must contain 7-15 digits)` });
                continue;
            }
            if (!email && !mobile && !nameOnly) {
                results.rejected++;
                results.errors.push({ row: rowNum, error: 'Email or mobile is required' });
                continue;
            }
            const guestText = cell(row, guestsColIdx);
            const guestCount = (0, guestCount_1.parseGuestCount)(guestText);
            if (guestCount === null) {
                results.rejected++;
                results.errors.push({ row: rowNum, error: guestText ? `Invalid ${guestCount_1.GUEST_COUNT_HEADER} '${guestText}' (must be a whole number from 1 to ${guestCount_1.MAX_GUESTS_PER_PASS})` : `${guestCount_1.GUEST_COUNT_HEADER} is required` });
                continue;
            }
            const mobileKey = mobileIdentity(mobile);
            if ((email && seenEmails.has(email)) || (mobileKey && seenMobiles.has(mobileKey))) {
                results.rejected++;
                results.duplicateCount++;
                results.errors.push({ row: rowNum, error: `Duplicate invitee in file (${email || mobile})` });
                continue;
            }
            if (email)
                seenEmails.add(email);
            if (mobileKey)
                seenMobiles.add(mobileKey);
            // Access granted by this row
            let rowAccess;
            if (targetSession) {
                rowAccess = [{ sessionId: String(targetSession._id), allowed: true }];
            }
            else if (sessionColMap.size > 0) {
                rowAccess = [...sessionColMap.entries()].map(([colIdx, sessionId]) => {
                    const v = cleanCellValue(row[colIdx]).toUpperCase();
                    return { sessionId, allowed: !['N', 'NO', 'FALSE', '0'].includes(v) };
                });
            }
            else {
                rowAccess = ownSessionIds.map((sessionId) => ({ sessionId, allowed: true }));
            }
            const emailMatch = email ? byEmail.get(email) : undefined;
            const mobileMatch = mobileKey ? byMobile.get(mobileKey) : undefined;
            if (emailMatch && mobileMatch && String(emailMatch._id) !== String(mobileMatch._id)) {
                results.rejected++;
                results.errors.push({ row: rowNum, error: `Email ${email} belongs to ${emailMatch.name} but mobile ${mobile} belongs to ${mobileMatch.name}` });
                continue;
            }
            const existing = emailMatch || mobileMatch
                || nameOnly?.find({ name, companyName: company, professionalIdentity, secondaryIdentity, foodType: food || undefined, guestCount }, (g) => matchedIds.has(String(g._id)))
                || null;
            if (existing && matchedIds.has(String(existing._id))) {
                results.rejected++;
                results.duplicateCount++;
                results.errors.push({ row: rowNum, error: `Duplicate invitee in file (${email || mobile})` });
                continue;
            }
            if (existing) {
                matchedIds.add(String(existing._id));
                if (targetSession && !inSessionLists(existing))
                    shared.push(existing._id);
                if (hasHistory(existing) || inLockedSet(existing))
                    results.alreadyInvited++;
                const access = new Map((existing.sessionAccess || []).map((sa) => [String(sa.sessionId), sa.allowed]));
                const hadImplicitAll = access.size === 0;
                if (targetSession) {
                    if (!hadImplicitAll)
                        access.set(String(targetSession._id), true);
                }
                else if (hasHistory(existing)) {
                    // Already invited: never take access away
                    if (!hadImplicitAll)
                        rowAccess.filter((a) => a.allowed).forEach((a) => access.set(a.sessionId, true));
                }
                else {
                    access.clear();
                    rowAccess.forEach((a) => access.set(a.sessionId, a.allowed));
                }
                // Only fill what the guest is missing; never replace their details with different (or blank) values, and
                // never take an email or number another guest on this event already has
                const kept = [];
                if (name !== existing.name)
                    kept.push(`name '${existing.name}'`);
                if (email) {
                    if (!existing.email && !byEmail.has(email)) {
                        existing.email = email;
                        byEmail.set(email, existing);
                    }
                    else if (existing.email && existing.email.toLowerCase() !== email)
                        kept.push(`email '${existing.email}'`);
                }
                if (mobileKey) {
                    if (!existing.mobile && !byMobile.has(mobileKey)) {
                        existing.mobile = mobile;
                        byMobile.set(mobileKey, existing);
                    }
                    else if (existing.mobile && mobileIdentity(existing.mobile) !== mobileKey)
                        kept.push(`mobile '${existing.mobile}'`);
                }
                const existingCompany = existing.companyName || existing.company;
                if (company) {
                    if (!existingCompany) {
                        existing.companyName = company;
                        existing.company = company;
                    }
                    else if (existingCompany !== company)
                        kept.push(`company '${existingCompany}'`);
                }
                if (professionalIdentity && !existing.professionalIdentity)
                    existing.professionalIdentity = professionalIdentity;
                if (secondaryIdentity && !existing.secondaryIdentity)
                    existing.secondaryIdentity = secondaryIdentity;
                // the number of people the pass admits follows the latest sheet (a family can grow or shrink after it was invited)
                if ((0, guestCount_1.guestLimit)(existing) !== guestCount)
                    results.notices.push({ row: rowNum, message: `${existing.name}: ${guestCount_1.GUEST_COUNT_HEADER} changed from ${(0, guestCount_1.guestLimit)(existing)} to ${guestCount}` });
                existing.guestCount = guestCount;
                if (food)
                    existing.foodType = food;
                if (kept.length)
                    results.notices.push({ row: rowNum, message: `Matches ${existing.name}; kept the existing ${kept.join(', ')}` });
                existing.sessionAccess = [...access.entries()].map(([sessionId, allowed]) => ({ sessionId: new mongoose_1.default.Types.ObjectId(sessionId), allowed }));
                changedGuests.push(existing);
                results.updated++;
            }
            else {
                toInsert.push({
                    eventId: new mongoose_1.default.Types.ObjectId(eventId),
                    name,
                    email: email || undefined,
                    mobile: mobile || undefined,
                    companyName: company || undefined,
                    company: company || undefined,
                    professionalIdentity: professionalIdentity || undefined,
                    secondaryIdentity: secondaryIdentity || undefined,
                    foodType: food || undefined,
                    guestCount,
                    sessionAccess: rowAccess.map((a) => ({ sessionId: new mongoose_1.default.Types.ObjectId(a.sessionId), allowed: a.allowed })),
                    invitationStatus: Invitee_2.InvitationStatus.PENDING,
                    rsvpStatus: Invitee_2.RsvpStatus.PENDING
                });
            }
        }
        if (!dryRun)
            await (0, saveGuests_1.saveGuests)(changedGuests);
        // A file where every row was rejected must not wipe the current list
        if (matchedIds.size === 0 && toInsert.length === 0) {
            return results;
        }
        // The upload becomes lists of at most IMPORT_SET_SIZE guests each (one list when it is small); guests already in the event are never
        // copied into them. A failed insert takes every list made by this upload back out, so the event looks exactly as before.
        let newSetId = null; // the first list: the one a Replace names as what superseded the older guests
        const newSetIds = [];
        const baseName = (options.fileName || 'Uploaded list').slice(0, 190);
        if (dryRun) {
            results.imported = toInsert.length;
            results.setsToCreate = Math.ceil((toInsert.length + shared.length) / exports.IMPORT_SET_SIZE);
        }
        else if (toInsert.length + shared.length > 0) {
            const entries = [...toInsert, ...shared.map((sharedId) => ({ sharedId }))];
            const parts = Math.ceil(entries.length / exports.IMPORT_SET_SIZE);
            const takeBack = async () => {
                if (!newSetIds.length)
                    return;
                await Invitee_1.Invitee.deleteMany({ inviteeSetId: { $in: newSetIds }, invitationStatus: Invitee_2.InvitationStatus.PENDING, rsvpStatus: Invitee_2.RsvpStatus.PENDING }).setOptions({ includeArchived: true });
                await InviteeSet_1.InviteeSet.deleteMany({ _id: { $in: newSetIds } });
            };
            try {
                for (let part = 0; part < parts; part++) {
                    const chunk = entries.slice(part * exports.IMPORT_SET_SIZE, (part + 1) * exports.IMPORT_SET_SIZE);
                    const rows = chunk.filter((e) => !e.sharedId);
                    const created = await InviteeSet_1.InviteeSet.create({
                        eventId: new mongoose_1.default.Types.ObjectId(eventId),
                        sessionId: targetSession ? targetSession._id : null,
                        name: parts > 1 ? `${baseName} (${part + 1} of ${parts})` : baseName,
                        mode,
                        createdBy: new mongoose_1.default.Types.ObjectId(organizerId),
                        createdByRole: options.role,
                        importedCount: chunk.length,
                        memberIds: chunk.filter((e) => e.sharedId).map((e) => e.sharedId)
                    });
                    newSetIds.push(created._id);
                    rows.forEach((row) => { row.inviteeSetId = created._id; });
                    if (rows.length)
                        await invitee_repository_1.inviteeRepository.insertMany(rows);
                }
            }
            catch (err) {
                await takeBack();
                throw err;
            }
            newSetId = newSetIds[0];
            results.setId = String(newSetId);
            results.setIds = newSetIds.map(String);
            results.imported = toInsert.length;
        }
        // Replace: only never-invited guests of unlocked lists can be superseded, and they are archived, not deleted.
        // Append (and any guest with history, or in a locked list) leaves everything as it was.
        if (mode === InviteeSet_1.ImportMode.REPLACE) {
            const notInFile = existingInvitees.filter((inv) => !matchedIds.has(String(inv._id)) && !hasHistory(inv) && !inLockedSet(inv));
            results.preservedSets = lockedSets.size;
            // guests of earlier lists whose delivery failed or never settled are not "never invited": they are kept and stay retryable
            for (const inv of existingInvitees) {
                if (matchedIds.has(String(inv._id)))
                    continue;
                const state = (0, inviteeSet_service_1.deliveryStateOf)(activity.get(String(inv._id)));
                if (state === 'FAILED')
                    results.failedKept++;
                else if (state === 'UNKNOWN')
                    results.unknownKept++;
            }
            const actorId = new mongoose_1.default.Types.ObjectId(organizerId);
            const archive = async (ids) => {
                if (!ids.length)
                    return;
                const now = new Date();
                try {
                    // The conditions are re-checked by the database in the same step, so a guest who was invited a moment ago is skipped
                    if (dryRun) {
                        results.archived += ids.length;
                        results.removed += ids.length;
                        return;
                    }
                    const res = await Invitee_1.Invitee.updateMany({ _id: { $in: ids }, archivedAt: null, invitationStatus: Invitee_2.InvitationStatus.PENDING, rsvpStatus: Invitee_2.RsvpStatus.PENDING, qrTokenHash: null }, { $set: { archivedAt: now, archivedReason: 'SUPERSEDED_BY_UPLOAD', supersededBySetId: newSetId, archivedBy: actorId, archivedByRole: options.role } });
                    results.archived += res.modifiedCount;
                    results.removed += res.modifiedCount;
                }
                catch (err) {
                    // undo whatever part was applied and take the new list back out, so a failed Replace changes nothing
                    await Invitee_1.Invitee.updateMany({ supersededBySetId: newSetId, archivedBy: actorId }, { $set: { archivedAt: null, supersededBySetId: null, archivedBy: null, archivedByRole: null }, $unset: { archivedReason: '' } });
                    if (newSetIds.length) {
                        await Invitee_1.Invitee.deleteMany({ inviteeSetId: { $in: newSetIds }, invitationStatus: Invitee_2.InvitationStatus.PENDING, rsvpStatus: Invitee_2.RsvpStatus.PENDING });
                        await InviteeSet_1.InviteeSet.deleteMany({ _id: { $in: newSetIds } });
                    }
                    throw err;
                }
            };
            if (targetSession) {
                const sid = String(targetSession._id);
                const otherOwnSessions = ownSessionIds.filter((id) => id !== sid);
                const toArchive = [];
                const leaving = [];
                for (const inv of notInFile) {
                    const access = (inv.sessionAccess || []).map((sa) => ({ sessionId: String(sa.sessionId), allowed: sa.allowed }));
                    const wasAllowed = access.length === 0 || access.some((a) => a.sessionId === sid && a.allowed);
                    if (!wasAllowed)
                        continue;
                    const remaining = access.length === 0
                        ? otherOwnSessions.map((sessionId) => ({ sessionId, allowed: true }))
                        : access.filter((a) => a.sessionId !== sid);
                    if (!remaining.some((a) => a.allowed)) {
                        toArchive.push(inv._id);
                    }
                    else {
                        inv.sessionAccess = remaining.map((a) => ({ sessionId: new mongoose_1.default.Types.ObjectId(a.sessionId), allowed: a.allowed }));
                        leaving.push(inv);
                        results.removed++;
                    }
                }
                if (!dryRun)
                    await (0, saveGuests_1.saveGuests)(leaving);
                await archive(toArchive);
            }
            else {
                await archive(notInFile.map((inv) => inv._id));
            }
        }
        if (dryRun) {
            const lockedGuests = existingInvitees.filter((inv) => lockedSets.has((0, inviteeSet_service_1.setKeyOf)(inv)));
            const lockedKept = lockedGuests.length;
            // of those, the ones who were really invited; the rest sit in a sent list that is kept whole
            const lockedInvitedKept = lockedGuests.filter(hasHistory).length;
            results.dryRun = true;
            results.preview = {
                totalRows: results.totalRows, validNew: results.imported, duplicateRows: results.duplicateCount, matchedExistingGuests: matchedIds.size, alreadyInvited: results.alreadyInvited,
                existingActive: existingInvitees.length, lockedGuestsKept: lockedKept, lockedInvitedKept, lockedNotInvitedKept: lockedKept - lockedInvitedKept, failedKept: results.failedKept, unknownKept: results.unknownKept,
                wouldSetAside: results.archived, removedFromSession: results.removed - results.archived, preservedSets: results.preservedSets, rejectedRows: results.rejected, errors: results.errors.slice(0, 20)
            };
            return results;
        }
        if (results.archived > 0) {
            // one summary entry: who set how many guests aside, because of which upload (the guests themselves carry the same facts)
            await auditLog_service_1.auditLogService.record({
                actorId: organizerId, actorRole: options.role, eventId, organizerId: event.organizerId,
                action: 'INVITEE_SET_ASIDE', entityType: 'InviteeSet', entityId: newSetId,
                description: 'Never-invited guests removed from the list by a Replace',
                metadata: { setId: results.setId, mode, archived: results.archived, failedKept: results.failedKept, unknownKept: results.unknownKept, preservedSets: results.preservedSets }
            });
        }
        return results;
    }
};
