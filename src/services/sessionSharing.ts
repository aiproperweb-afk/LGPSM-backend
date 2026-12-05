import mongoose from 'mongoose';
import { Invitee } from '../models/Invitee';
import { Session, InviteeSource } from '../models/Session';

/**
 * Before guests are taken out of one session, sessions that share its guest list ("keep the same invitees as") stop sharing, each keeping
 * its own copy, so that the change stays in the chosen session. `sessions` are all the event's sessions.
 */
export async function stopSharingList(eventId: unknown, target: any, sessions: any[]): Promise<void> {
  const event = eventId as mongoose.Types.ObjectId;
  const sessionId = String(target._id);
  const listOwner = target.inviteeSource === InviteeSource.COPY_SESSION && target.sourceSessionId ? String(target.sourceSessionId) : null;
  const copies = sessions.filter((s) => s.inviteeSource === InviteeSource.COPY_SESSION && String(s.sourceSessionId) === sessionId);

  // The sessions involved get their own written access before anything is taken away
  const give = async (from: string, to: mongoose.Types.ObjectId) => {
    // (an entry already naming the new owner is stale: a session that shared a list was decided by that list alone)
    await Invitee.updateMany({ eventId: event, 'sessionAccess.0': { $exists: true } }, { $pull: { sessionAccess: { sessionId: to } } });
    await Invitee.updateMany({ eventId: event, sessionAccess: { $elemMatch: { sessionId: from, allowed: true } } }, { $push: { sessionAccess: { sessionId: to, allowed: true } } });
  };
  // A guest whose rules named only a stale entry would be left with none, which means "every session": give them an explicit "no" first
  const keepExplicit = async (stale: mongoose.Types.ObjectId) => Invitee.updateMany(
    { eventId: event, 'sessionAccess.sessionId': stale, 'sessionAccess.1': { $exists: false } },
    { $push: { sessionAccess: { sessionId: new mongoose.Types.ObjectId(listOwner || sessionId), allowed: false } } }
  );
  if (listOwner) {
    await keepExplicit(target._id);
    await give(listOwner, target._id);
    await Session.updateOne({ _id: target._id }, { inviteeSource: InviteeSource.NEW_LIST, sourceSessionId: null });
  }
  for (const copy of copies) {
    await keepExplicit(copy._id);
    await give(sessionId, copy._id);
    await Session.updateOne({ _id: copy._id }, { inviteeSource: InviteeSource.NEW_LIST, sourceSessionId: null });
  }
}
