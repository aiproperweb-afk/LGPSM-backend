"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.stopSharingList = stopSharingList;
const mongoose_1 = __importDefault(require("mongoose"));
const Invitee_1 = require("../models/Invitee");
const Session_1 = require("../models/Session");
/**
 * Before guests are taken out of one session, sessions that share its guest list ("keep the same invitees as") stop sharing, each keeping
 * its own copy, so that the change stays in the chosen session. `sessions` are all the event's sessions.
 */
async function stopSharingList(eventId, target, sessions) {
    const event = eventId;
    const sessionId = String(target._id);
    const listOwner = target.inviteeSource === Session_1.InviteeSource.COPY_SESSION && target.sourceSessionId ? String(target.sourceSessionId) : null;
    const copies = sessions.filter((s) => s.inviteeSource === Session_1.InviteeSource.COPY_SESSION && String(s.sourceSessionId) === sessionId);
    // The sessions involved get their own written access before anything is taken away
    const give = async (from, to) => {
        // (an entry already naming the new owner is stale: a session that shared a list was decided by that list alone)
        await Invitee_1.Invitee.updateMany({ eventId: event, 'sessionAccess.0': { $exists: true } }, { $pull: { sessionAccess: { sessionId: to } } });
        await Invitee_1.Invitee.updateMany({ eventId: event, sessionAccess: { $elemMatch: { sessionId: from, allowed: true } } }, { $push: { sessionAccess: { sessionId: to, allowed: true } } });
    };
    // A guest whose rules named only a stale entry would be left with none, which means "every session": give them an explicit "no" first
    const keepExplicit = async (stale) => Invitee_1.Invitee.updateMany({ eventId: event, 'sessionAccess.sessionId': stale, 'sessionAccess.1': { $exists: false } }, { $push: { sessionAccess: { sessionId: new mongoose_1.default.Types.ObjectId(listOwner || sessionId), allowed: false } } });
    if (listOwner) {
        await keepExplicit(target._id);
        await give(listOwner, target._id);
        await Session_1.Session.updateOne({ _id: target._id }, { inviteeSource: Session_1.InviteeSource.NEW_LIST, sourceSessionId: null });
    }
    for (const copy of copies) {
        await keepExplicit(copy._id);
        await give(sessionId, copy._id);
        await Session_1.Session.updateOne({ _id: copy._id }, { inviteeSource: Session_1.InviteeSource.NEW_LIST, sourceSessionId: null });
    }
}
