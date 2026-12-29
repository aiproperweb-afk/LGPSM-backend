import { withSharedLock } from '../utils/sharedLock';
import { Session } from '../models/Session';
import { stopSharingList } from './sessionSharing';
import { accessSessionIdFor, inviteesAllowedFilter, inviteeAllowedInSession } from '../utils/sessionAccess';
import mongoose from 'mongoose';
import { Invitee, IInvitee, InvitationStatus, RsvpStatus } from '../models/Invitee';
import { InviteeSet } from '../models/InviteeSet';
import { eventHasEnded } from '../utils/eventLifecycle';
import { Invitation, InvitationDeliveryStatus } from '../models/Invitation';
import { CheckIn } from '../models/CheckIn';
import { CredentialEvent } from '../models/CredentialEvent';
import { Event, EventStatus } from '../models/Event';
import { User, Role } from '../models/User';
import { auditLogService } from './auditLog.service';
import { whatsappService } from './whatsapp.service';
import { guestLimit } from '../utils/guestCount';

// Guests without a tracked list (added by hand, or before lists were tracked) are treated as one "earlier" list.
export const LEGACY_SET = 'legacy';
export const ALL_SETS = 'all';
export const setKeyOf = (inv: Pick<IInvitee, 'inviteeSetId'>): string => (inv.inviteeSetId ? String(inv.inviteeSetId) : LEGACY_SET);

export type DeliveryState = 'NOT_SENT' | 'SENT' | 'FAILED' | 'UNKNOWN';

/** What has happened to one guest, from every record that can say so (the guest row alone is not enough). */
export interface GuestActivity {
  /** An invitation was successfully dispatched (provider accepted) */
  sent: boolean;
  /** Attempted, never confirmed sent, and every attempt failed */
  failed: boolean;
  /** An attempt exists whose outcome was never settled (unfinished delivery record): not "failed", not "never invited" */
  unknown: boolean;
  /** Any invitation attempt or access pass exists at all */
  attempted: boolean;
  rsvp: boolean;
  checkedIn: boolean;
}

export const deliveryStateOf = (a: GuestActivity): DeliveryState => (a.sent ? 'SENT' : a.unknown ? 'UNKNOWN' : a.failed ? 'FAILED' : 'NOT_SENT');

/** Only a guest nothing has ever happened to can be set aside. */
export const neverAttempted = (a: GuestActivity): boolean => !a.attempted && !a.rsvp && !a.checkedIn;

export async function loadActivity(eventId: unknown, invitees: IInvitee[]): Promise<Map<string, GuestActivity>> {
  const eid = new mongoose.Types.ObjectId(String(eventId));
  const [invitations, checked, credentialed] = await Promise.all([
    Invitation.find({ eventId: eid }).select('inviteeId status').lean(),
    CheckIn.distinct('inviteeId', { eventId: eid }),
    CredentialEvent.distinct('inviteeId', { eventId: eid })
  ]);
  const byInvitee = new Map<string, string[]>();
  for (const row of invitations as any[]) {
    const k = String(row.inviteeId);
    byInvitee.set(k, [...(byInvitee.get(k) || []), row.status]);
  }
  const checkedIn = new Set(checked.map(String));
  const hasCredential = new Set(credentialed.map(String));
  const out = new Map<string, GuestActivity>();
  for (const inv of invitees) {
    const id = String(inv._id);
    const rows = byInvitee.get(id) || [];
    const sent = inv.invitationStatus === InvitationStatus.SENT || rows.includes(InvitationDeliveryStatus.SENT);
    const unknown = !sent && rows.includes(InvitationDeliveryStatus.PENDING);
    const failed = !sent && !unknown && (inv.invitationStatus === InvitationStatus.FAILED || rows.includes(InvitationDeliveryStatus.FAILED));
    out.set(id, {
      sent, failed, unknown,
      attempted: sent || failed || unknown || rows.length > 0 || !!inv.qrTokenHash || hasCredential.has(id),
      rsvp: inv.rsvpStatus !== RsvpStatus.PENDING,
      checkedIn: checkedIn.has(id)
    });
  }
  return out;
}

/** The authoritative lock state, from the server's records: a successful dispatch, an RSVP, or a check-in locks a list. */
export function lockReasonsBySet(invitees: IInvitee[], activity: Map<string, GuestActivity>): Map<string, { sent: number; rsvp: number; checkedIn: number }> {
  const out = new Map<string, { sent: number; rsvp: number; checkedIn: number }>();
  for (const inv of invitees) {
    const a = activity.get(String(inv._id));
    if (!a || !(a.sent || a.rsvp || a.checkedIn)) continue;
    const k = setKeyOf(inv);
    const r = out.get(k) || { sent: 0, rsvp: 0, checkedIn: 0 };
    if (a.sent) r.sent++;
    if (a.rsvp) r.rsvp++;
    if (a.checkedIn) r.checkedIn++;
    out.set(k, r);
  }
  return out;
}

export const lockedSetKeys = (invitees: IInvitee[], activity: Map<string, GuestActivity>): Set<string> => new Set(lockReasonsBySet(invitees, activity).keys());

// Import and restore both read "who is on the list" and then write; running them one at a time per event stops a restore
// and an upload from creating the same person twice. Requests on this server queue in memory first; the shared lock then keeps
// other server instances out, so a second or a backup server is safe to run.
const chains = new Map<string, Promise<unknown>>();
export function withEventLock<T>(eventId: string, fn: () => Promise<T>): Promise<T> {
  const prev = chains.get(eventId) || Promise.resolve();
  const run = prev.catch(() => undefined).then(() => withSharedLock(`event:${eventId}`, fn));
  const tail = run.catch(() => undefined);
  chains.set(eventId, tail);
  tail.then(() => { if (chains.get(eventId) === tail) chains.delete(eventId); });
  return run;
}

const SESSION_VIEW = 'session:';
type ListLike = { _id: unknown; sessionId?: unknown; memberIds?: unknown[] };

/** A list's guests: the ones whose record it holds, and the ones it shares with an earlier list */
export const listHolds = (list: ListLike, guest: Pick<IInvitee, 'inviteeSetId'> & { _id?: unknown }): boolean =>
  setKeyOf(guest) === String(list._id) || (list.memberIds || []).some((id) => String(id) === String(guest._id));

export const listFilter = (list: ListLike) => ({ $or: [{ inviteeSetId: list._id }, { _id: { $in: list.memberIds || [] } }] });

/** The event ran (it has ended or was closed). A cancelled event did not, so its lists stay. */
const eventIsOver = (event: any): boolean => event.status !== EventStatus.CANCELLED && (event.status === EventStatus.COMPLETED || eventHasEnded(event));

const KEPT_UNTIL_OVER = 'Invitations were sent or tried for guests of this list, or one of them answered or checked in. It can be deleted after the event is over.';

/** Why a list cannot be deleted now; null when it can */
function deleteBlock(event: any, members: IInvitee[], activity: Map<string, GuestActivity>): string | null {
  if (event.status === EventStatus.CANCELLED) return 'This event is cancelled, so its lists are kept.';
  if (eventIsOver(event)) return null;
  return members.some((m) => !neverAttempted(activity.get(String(m._id))!)) ? KEPT_UNTIL_OVER : null;
}

/** Which list an id names: an uploaded one, the guests added by hand, or a session that has no list of its own */
function parseListId(setId: string): { kind: 'list' | 'manual' | 'session'; id: string } {
  if (setId === LEGACY_SET) return { kind: 'manual', id: '' };
  const session = setId.startsWith(SESSION_VIEW);
  const id = session ? setId.slice(SESSION_VIEW.length) : setId;
  if (!mongoose.Types.ObjectId.isValid(id)) throw fail(400, 'Invalid list id');
  return { kind: session ? 'session' : 'list', id };
}

async function ownSession(eventId: unknown, sessionId: string) {
  const session: any = await Session.findOne({ _id: sessionId, eventId: eventId as never });
  if (!session) throw fail(404, 'List not found');
  if (accessSessionIdFor(session) !== String(session._id)) throw fail(409, `"${session.name}" keeps the same invitees as another session; change that session's list instead.`, 'SHARED_LIST');
  return session;
}

const mobileKey = (m?: string) => whatsappService.normalizePhoneNumber(m);
const fail = (statusCode: number, message: string, code?: string) => Object.assign(new Error(message), { statusCode, code, message });

type Actor = { userId: string; role: string };

/** Owner organizer or admin only. System Users (and anyone else) are refused here as well as at the route. */
async function manageableEvent(actor: Actor, eventId: string) {
  if (!mongoose.Types.ObjectId.isValid(eventId)) throw fail(400, 'Invalid event id');
  if (actor.role !== Role.ADMIN && actor.role !== Role.ORGANIZER) throw fail(403, 'Not permitted to manage invitee lists');
  const event: any = actor.role === Role.ADMIN ? await Event.findById(eventId) : await Event.findOne({ _id: eventId, organizerId: actor.userId });
  if (!event) throw fail(404, 'Event not found or inaccessible');
  return event;
}

const nameMap = async (ids: unknown[]) => {
  const valid = [...new Set(ids.filter(Boolean).map(String))].filter((i) => mongoose.Types.ObjectId.isValid(i));
  const users = valid.length ? await User.find({ _id: { $in: valid } }).select('fullName role').lean() : [];
  return new Map((users as any[]).map((u) => [String(u._id), { id: String(u._id), name: u.fullName as string, role: u.role as string }]));
};

const REASON_TEXT: Record<string, string> = { SUPERSEDED_BY_UPLOAD: 'Replaced by a newer upload', REMOVED_BY_ORGANIZER: 'Removed from the guest list' };

/**
 * What each uploaded list of an event is called: "<session>_set_1", "_set_2" ... counted per session in the order they were uploaded.
 * A list uploaded to the whole event is counted under its only session, or under "All sessions" when it has several. Deleted lists keep
 * their place, so the numbers of the others do not move. A list someone renamed shows the name they gave it.
 */
export async function listNames(eventId: unknown): Promise<Map<string, string>> {
  const [sets, sessions] = await Promise.all([
    InviteeSet.find({ eventId: eventId as never }).select('name renamed sessionId').sort({ createdAt: 1, _id: 1 }).lean(),
    Session.find({ eventId: eventId as never }).select('name').sort({ 'schedule.start': 1 }).lean()
  ]);
  const sessionName = new Map((sessions as any[]).map((s) => [String(s._id), s.name as string]));
  const only = sessions.length === 1 ? String((sessions[0] as any)._id) : '';
  const counted = new Map<string, number>();
  const names = new Map<string, string>();
  for (const set of sets as any[]) {
    const own = set.sessionId && sessionName.has(String(set.sessionId)) ? String(set.sessionId) : only;
    const n = (counted.get(own) ?? 0) + 1;
    counted.set(own, n);
    names.set(String(set._id), set.renamed ? set.name : `${sessionName.get(own) ?? 'All sessions'}_set_${n}`);
  }
  return names;
}

/** A list for guests whose record was held by a list that no longer has them, filed under a session they still attend. */
async function keepInNewList(eid: mongoose.Types.ObjectId, sessionId: string, group: IInvitee[], actor: Actor) {
  const home = await InviteeSet.create({
    eventId: eid, sessionId: sessionId ? new mongoose.Types.ObjectId(sessionId) : null, name: 'Guest list', mode: 'APPEND' as any,
    createdBy: mongoose.Types.ObjectId.isValid(actor.userId) ? new mongoose.Types.ObjectId(actor.userId) : undefined, createdByRole: actor.role,
    importedCount: group.length
  });
  await Invitee.updateMany({ _id: { $in: group.map((g) => g._id) } }, { $set: { inviteeSetId: home._id } });
}

export const inviteeSetService = {
  async list(actor: Actor, eventId: string) {
    const event = await manageableEvent(actor, eventId);
    const eid = new mongoose.Types.ObjectId(eventId);
    const [invitees, sets] = await Promise.all([
      Invitee.find({ eventId: eid }).select('inviteeSetId invitationStatus rsvpStatus qrTokenHash createdAt sessionAccess').lean<IInvitee[]>(),
      InviteeSet.find({ eventId: eid }).sort({ createdAt: 1 }).lean()
    ]);
    const allSets = sets as any[];
    const removedSets = allSets.filter((s) => s.removedAt);
    // lists the organizer deleted stay as history only; they are not active lists
    sets.splice(0, sets.length, ...allSets.filter((s) => !s.removedAt));
    const activity = await loadActivity(eid, invitees);
    // every list a guest is in: the one holding their record, and the ones sharing them
    const sharedIn = new Map<string, string[]>();
    for (const s of sets as any[]) for (const id of s.memberIds || []) sharedIn.set(String(id), [...(sharedIn.get(String(id)) || []), String(s._id)]);
    const keysOf = (inv: IInvitee) => [...new Set([setKeyOf(inv), ...(sharedIn.get(String(inv._id)) || [])])];
    // when invitations from each list went out: the first and the latest successful hand-off
    const setsOf = new Map(invitees.map((i) => [String(i._id), keysOf(i)]));
    const sentRows = await Invitation.find({ eventId: eid, status: InvitationDeliveryStatus.SENT }).select('inviteeId sentAt createdAt').lean();
    const sentSpan = new Map<string, { first: Date; last: Date }>();
    for (const row of sentRows as any[]) {
      const at: Date | undefined = row.sentAt || row.createdAt;
      if (!at) continue;
      for (const k of setsOf.get(String(row.inviteeId)) || []) {
        const cur = sentSpan.get(k);
        sentSpan.set(k, cur ? { first: at < cur.first ? at : cur.first, last: at > cur.last ? at : cur.last } : { first: at, last: at });
      }
    }
    const aside = await Invitee.aggregate([{ $match: { eventId: eid, archivedAt: { $ne: null } } }, { $group: { _id: { $ifNull: ['$inviteeSetId', LEGACY_SET] }, n: { $sum: 1 } } }]).option({ includeArchived: true } as any);
    const asideBySet = new Map<string, number>(aside.map((r: any) => [String(r._id), r.n]));
    const rows = new Map<string, { total: number; sent: number; notSent: number; failed: number; unknown: number; rsvp: number; checkedIn: number }>();
    // a list uploaded to one session counts the guests who can still attend it (a guest removed from that session is no longer in it)
    const sessionsOfEvent = await Session.find({ eventId: eid }).lean();
    const boundTo = new Map((sets as any[]).filter((s) => s.sessionId).map((s) => [String(s._id), sessionsOfEvent.find((x: any) => String(x._id) === String(s.sessionId))]));
    const membersByKey = new Map<string, IInvitee[]>();
    for (const inv of invitees) {
      for (const k of keysOf(inv)) {
        const bound = boundTo.get(k);
        if (bound && !inviteeAllowedInSession(inv, bound as any)) continue;
        const r = rows.get(k) || { total: 0, sent: 0, notSent: 0, failed: 0, unknown: 0, rsvp: 0, checkedIn: 0 };
        const a = activity.get(String(inv._id))!;
        r.total++;
        const state = deliveryStateOf(a);
        if (state === 'SENT') r.sent++; else if (state === 'UNKNOWN') r.unknown++; else if (state === 'FAILED') r.failed++; else r.notSent++;
        if (a.rsvp) r.rsvp++;
        if (a.checkedIn) r.checkedIn++;
        rows.set(k, r);
        membersByKey.set(k, [...(membersByKey.get(k) || []), inv]);
      }
    }
    const people = await nameMap(sets.map((s: any) => s.createdBy));
    const shown = await listNames(eid);
    const shape = (id: string, base: Record<string, unknown>) => {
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
    const out: any[] = (sets as any[]).map((s) => shape(String(s._id), {
      name: shown.get(String(s._id)) ?? s.name, fileName: s.name, source: 'EXCEL', mode: s.mode, sessionId: boundTo.get(String(s._id)) ? String(s.sessionId) : null, createdAt: s.createdAt,
      uploadedBy: s.createdBy ? people.get(String(s.createdBy)) || null : null, importedCount: s.importedCount ?? null
    }));
    // guests added by hand have no file: show when the first of them was added
    const legacyTimes = invitees.filter((i) => setKeyOf(i) === LEGACY_SET && (i as any).createdAt).map((i) => new Date((i as any).createdAt).getTime());
    const legacyAddedAt = legacyTimes.length ? new Date(Math.min(...legacyTimes)) : null;
    // set-aside guests are shown under Set-aside guests, not as a list: a list with nobody left in it is not displayed
    if (rows.has(LEGACY_SET)) {
      out.unshift(shape(LEGACY_SET, { name: 'Manual', source: 'MANUAL', mode: 'APPEND', sessionId: null, createdAt: legacyAddedAt, uploadedBy: null, importedCount: null }));
    }
    const archivedCount = [...asideBySet.values()].reduce((a, b) => a + b, 0);

    // A session whose guests come from other sessions' lists (it has no upload of its own) is shown as a list too, so every session has its
    // dataset: "Activity & Fun" holding the guests of Lunch and Dinner. Only when the event keeps a list per session.
    const sessionLists: any[] = [];
    if ((sets as any[]).some((x) => x.sessionId)) {
      const sessions = await Session.find({ eventId: eid }).sort({ 'schedule.start': 1 });
      const own = new Set((sets as any[]).filter((x) => x.sessionId).map((x) => String(x.sessionId)));
      for (const sess of sessions) {
        if (own.has(String(sess._id))) continue;
        const allowed = invitees.filter((i) => inviteeAllowedInSession(i, sess as any));
        if (allowed.length === 0) continue;
        const r = { total: 0, sent: 0, notSent: 0, failed: 0, unknown: 0, rsvp: 0, checkedIn: 0 };
        for (const { _id } of allowed) {
          const a = activity.get(String(_id));
          if (!a) continue;
          r.total++;
          const state = deliveryStateOf(a);
          if (state === 'SENT') r.sent++; else if (state === 'UNKNOWN') r.unknown++; else if (state === 'FAILED') r.failed++; else r.notSent++;
          if (a.rsvp) r.rsvp++;
          if (a.checkedIn) r.checkedIn++;
        }
        // a session that shares another's guests is changed through that session
        const shared = accessSessionIdFor(sess as any) !== String(sess._id);
        const blocked = shared ? 'This session keeps the same invitees as another session; change that session\'s list instead.' : deleteBlock(event, allowed, activity);
        sessionLists.push({ id: `session:${sess._id}`, name: sess.name, source: 'SESSION', mode: 'APPEND', sessionId: String(sess._id), createdAt: null, uploadedBy: null, importedCount: null, ...r, unsent: r.notSent, setAside: 0, locked: false, lockReasons: null, replaceableGuests: 0, firstSentAt: null, lastSentAt: null, shared, deletable: blocked === null, deleteBlockedReason: blocked });
      }
    }
    const removedBy = await nameMap(removedSets.map((s: any) => s.removedBy));
    const removedLists = removedSets.map((s: any) => ({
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
  async clearUnused(actor: Actor, eventId: string): Promise<{ deletedInvitees: number; deletedLists: number }> {
    const event = await manageableEvent(actor, eventId);
    if (event.status === EventStatus.COMPLETED || event.status === EventStatus.CANCELLED || eventHasEnded(event)) throw fail(409, 'This event is over or closed, so its invitee lists cannot be changed.', 'EVENT_CLOSED');
    const eid = new mongoose.Types.ObjectId(eventId);
    // What really happened to guests counts: an invitation attempt (delivered, failed, or begun and never confirmed, which may still have reached the guest),
    // a check-in, an answer, or a printed card. A pass that was only made (never put in an invitation or on a printed card) reached nobody, so it
    // does not block, and the reason is said when something does.
    const [attempt, checkIn, answered, printed] = await Promise.all([
      Invitation.findOne({ eventId: eid }).select('status').lean(),
      CheckIn.exists({ eventId: eid }),
      Invitee.exists({ eventId: eid, rsvpStatus: { $ne: RsvpStatus.PENDING } }).setOptions({ includeArchived: true } as any),
      Invitee.exists({ eventId: eid, cardDownloadedAt: { $ne: null } }).setOptions({ includeArchived: true } as any)
    ]);
    if (attempt || checkIn || answered || printed) {
      const why = attempt ? (attempt.status === InvitationDeliveryStatus.PENDING ? 'a send was started and never confirmed' : 'an invitation was sent or tried') : printed ? 'cards were downloaded' : checkIn ? 'a guest checked in' : 'a guest answered';
      throw fail(409, `Guests may already have been contacted for this event (${why}), so its invitee lists cannot be deleted.`, 'HAS_HISTORY');
    }
    // passes made for guests who were never contacted go with those guests
    await CredentialEvent.deleteMany({ eventId: eid });
    const invitees = await Invitee.deleteMany({ eventId: eid }).setOptions({ includeArchived: true } as any);
    const lists = await InviteeSet.deleteMany({ eventId: eid });
    return { deletedInvitees: invitees.deletedCount || 0, deletedLists: lists.deletedCount || 0 };
  },

  /**
   * Deletes a list: its guests leave THIS list and, for a session's list, only that session. A guest who is also in another list, or who can
   * attend another session, stays; one who has nothing else left is removed from the event. Before the event is over a list is kept once any
   * of its guests was contacted, answered or checked in; afterwards it can be deleted, and such guests are set aside, never erased.
   * `setId` is an uploaded list, `legacy` (guests added by hand) or `session:<id>` (a session without a list of its own).
   */
  async removeList(actor: Actor, eventId: string, setId: string) {
    const event = await manageableEvent(actor, eventId);
    const target = parseListId(setId);
    return withEventLock(eventId, async () => {
      const eid = new mongoose.Types.ObjectId(eventId);
      let [sessions, lists, guests] = await Promise.all([
        Session.find({ eventId: eid }).sort({ 'schedule.start': 1 }),
        InviteeSet.find({ eventId: eid, removedAt: null }).sort({ createdAt: 1 }),
        Invitee.find({ eventId: eid })
      ]);
      const list: any = target.kind === 'list' ? lists.find((l) => String(l._id) === target.id) : null;
      if (target.kind === 'list' && !list) throw fail(404, 'List not found');
      const view: any = target.kind === 'session' ? await ownSession(eid, target.id) : null;
      // (a list whose session has since been deleted belongs to no session: guests who attend any session are kept)
      const session: any = view ?? (list?.sessionId ? sessions.find((s) => String(s._id) === String(list.sessionId)) : null) ?? null;
      const sessionId: string | null = session ? String(session._id) : null;
      let affected = guests.filter((g) => (list ? listHolds(list, g) : view ? inviteeAllowedInSession(g, view) : !g.inviteeSetId));
      if (!list && affected.length === 0) throw fail(404, 'List not found');
      const shown = session ? affected.filter((g) => inviteeAllowedInSession(g, session)) : affected;
      const activity = await loadActivity(eid, affected);
      const blocked = deleteBlock(event, shown, activity);
      if (blocked) throw fail(409, blocked, 'SET_LOCKED');

      // sessions that keep the same invitees as this one hold on to them: only the chosen session's list is being deleted
      if (session) {
        await stopSharingList(eid, session, sessions);
        [sessions, guests] = await Promise.all([Session.find({ eventId: eid }).sort({ 'schedule.start': 1 }), Invitee.find({ eventId: eid })]);
        const ids = new Set(affected.map((g) => String(g._id)));
        affected = guests.filter((g) => ids.has(String(g._id)));
      }
      const sessionGone = !!list?.sessionId && !session;

      const actorId = mongoose.Types.ObjectId.isValid(actor.userId) ? new mongoose.Types.ObjectId(actor.userId) : null;
      const ownIds = sessions.filter((s) => accessSessionIdFor(s as any) === String(s._id)).map((s) => String(s._id));
      const erase: unknown[] = [], setAsideIds: unknown[] = [];
      // guests who stay but whose record this list held, and who are in no other list: they get a list for a session they still attend
      const homeless = new Map<string, IInvitee[]>();
      let removedFromSession = 0;
      for (const g of affected) {
        const others: any[] = lists.filter((l) => String(l._id) !== String(list?._id) && listHolds(l, g));
        const rules = g.sessionAccess.map((a) => ({ sessionId: String(a.sessionId), allowed: a.allowed }));
        let next: { sessionId: string; allowed: boolean }[] | null = null;
        let gone = false;
        if (sessionId) {
          // another list of this same session still puts them there
          const covered = !view && others.some((o) => String(o.sessionId) === sessionId);
          if (!covered && inviteeAllowedInSession(g, session)) {
            // no written rules means "every session": write them out, without this one
            const written = rules.length ? rules : ownIds.map((id) => ({ sessionId: id, allowed: true }));
            next = [...written.filter((a) => a.sessionId !== sessionId), { sessionId, allowed: false }];
            gone = !next.some((a) => a.allowed);
            removedFromSession++;
          }
        } else if (sessionGone && sessions.some((x) => inviteeAllowedInSession(g, x as any))) {
          // the session this list was for no longer exists: their place in other sessions is not part of it
        } else if (others.length === 0) {
          gone = true;
        } else if (others.every((o) => o.sessionId)) {
          // what is left is the sessions their other lists put them in
          next = [...new Set(others.map((o) => String(o.sessionId)))].map((id) => ({ sessionId: id, allowed: true }));
        }

        if (gone) {
          (neverAttempted(activity.get(String(g._id))!) ? erase : setAsideIds).push(g._id);
          continue;
        }
        const changes: Record<string, unknown> = {};
        if (next) changes.sessionAccess = next.map((a) => ({ sessionId: new mongoose.Types.ObjectId(a.sessionId), allowed: a.allowed }));
        const heldHere = list ? String(g.inviteeSetId) === String(list._id) : target.kind === 'manual';
        if (heldHere) {
          if (others[0]) {
            changes.inviteeSetId = others[0]._id;
            await InviteeSet.updateOne({ _id: others[0]._id }, { $pull: { memberIds: g._id } });
          } else {
            const stillIn = (next ?? rules).find((a) => a.allowed)?.sessionId ?? ownIds.find((id) => id !== sessionId) ?? '';
            homeless.set(stillIn, [...(homeless.get(stillIn) || []), g]);
          }
        }
        if (Object.keys(changes).length) await Invitee.updateOne({ _id: g._id }, { $set: changes });
      }

      for (const [stillIn, group] of homeless) await keepInNewList(eid, stillIn, group, actor);
      if (erase.length) {
        await Invitee.deleteMany({ _id: { $in: erase as any[] } });
        await InviteeSet.updateMany({ eventId: eid }, { $pull: { memberIds: { $in: erase } } });
      }
      if (setAsideIds.length) {
        await Invitee.updateMany({ _id: { $in: setAsideIds as any[] } }, { $set: { archivedAt: new Date(), archivedReason: 'REMOVED_BY_ORGANIZER', archivedBy: actorId, archivedByRole: actor.role } });
      }

      const removedAt = new Date();
      let name = view ? view.name : 'Manual';
      if (list) {
        name = (await listNames(eid)).get(String(list._id)) ?? list.name;
        await InviteeSet.updateOne({ _id: list._id }, { $set: { removedAt, removedBy: actorId, memberIds: [] } });
      }
      // another list whose own guests have all just gone is closed too
      const gone = new Set([...erase, ...setAsideIds].map(String));
      for (const ownerId of new Set(affected.filter((g) => gone.has(String(g._id)) && g.inviteeSetId && String(g.inviteeSetId) !== String(list?._id)).map((g) => String(g.inviteeSetId)))) {
        await inviteeSetService.afterGuestRemoved(ownerId, actor.userId);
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
  async afterGuestRemoved(inviteeSetId: unknown, actorId?: string) {
    if (!inviteeSetId || !mongoose.Types.ObjectId.isValid(String(inviteeSetId))) return;
    const list: any = await InviteeSet.findOne({ _id: inviteeSetId, removedAt: null });
    if (!list) return;
    if (typeof list.importedCount === 'number' && list.importedCount > 0) list.importedCount -= 1;
    const active = await Invitee.countDocuments({ eventId: list.eventId, ...listFilter(list) } as any);
    if (active > 0) { await list.save(); return; }
    const kept = await Invitee.countDocuments({ eventId: list.eventId, inviteeSetId: list._id }).setOptions({ includeArchived: true } as any);
    if (kept === 0) { await InviteeSet.deleteOne({ _id: list._id }); return; }
    list.removedAt = new Date();
    list.removedBy = actorId && mongoose.Types.ObjectId.isValid(actorId) ? new mongoose.Types.ObjectId(actorId) : null;
    await list.save();
  },

  /**
   * Takes guests who have just been removed from one session out of that session's lists, so uploading them again starts afresh
   * instead of bringing them back into the old list. A list left with nobody in it is closed.
   */
  async leaveSessionLists(actor: Actor, eventId: string, sessionId: string, inviteeIds: string[]) {
    const eid = new mongoose.Types.ObjectId(eventId);
    const lists: any[] = await InviteeSet.find({ eventId: eid, removedAt: null }).sort({ createdAt: 1, _id: 1 }).lean();
    const left = lists.filter((l) => String(l.sessionId || '') === sessionId);
    if (!left.length) return;
    const leftIds = new Set(left.map((l) => String(l._id)));
    await InviteeSet.updateMany({ _id: { $in: left.map((l) => l._id) } }, { $pull: { memberIds: { $in: inviteeIds.map((id) => new mongoose.Types.ObjectId(id)) } } });

    // guests whose record one of those lists holds move to another list they are in, or to a new one for a session they still attend
    const held = await Invitee.find({ _id: { $in: inviteeIds }, eventId: eid, inviteeSetId: { $in: left.map((l) => l._id) } });
    const sessions = await Session.find({ eventId: eid }).sort({ 'schedule.start': 1 });
    const homeless = new Map<string, IInvitee[]>();
    for (const g of held) {
      const other = lists.find((l) => !leftIds.has(String(l._id)) && listHolds(l, g));
      if (other) {
        await Invitee.updateOne({ _id: g._id }, { $set: { inviteeSetId: other._id } });
        await InviteeSet.updateOne({ _id: other._id }, { $pull: { memberIds: g._id } });
      } else {
        const stillIn = sessions.find((s) => String(s._id) !== sessionId && inviteeAllowedInSession(g, s as any));
        const key = stillIn ? accessSessionIdFor(stillIn as any) : '';
        homeless.set(key, [...(homeless.get(key) || []), g]);
      }
    }
    for (const [stillIn, group] of homeless) await keepInNewList(eid, stillIn, group, actor);

    for (const list of left) {
      const now: any = await InviteeSet.findById(list._id).lean();
      if (now && (await Invitee.countDocuments({ eventId: eid, ...listFilter(now) } as any)) === 0) await inviteeSetService.afterGuestRemoved(list._id, actor.userId);
    }
  },

  /** Renames any list. Guests added by hand, or a session without a list of its own, become a list of their own with that name. */
  async renameList(actor: Actor, eventId: string, setId: string, name: string) {
    const event = await manageableEvent(actor, eventId);
    if (event.status === EventStatus.CANCELLED) throw fail(409, 'This event is cancelled, so its invitee lists cannot be changed.', 'EVENT_CLOSED');
    const clean = String(name ?? '').trim().slice(0, 200);
    if (!clean) throw fail(400, 'Give the list a name.');
    const target = parseListId(setId);
    return withEventLock(eventId, async () => {
      if (target.kind === 'list') {
        const list: any = await InviteeSet.findOne({ _id: target.id, eventId, removedAt: null });
        if (!list) throw fail(404, 'List not found');
        list.name = clean;
        list.renamed = true;
        await list.save();
        return { id: String(list._id), name: list.name };
      }
      const view: any = target.kind === 'session' ? await ownSession(eventId, target.id) : null;
      const guests = await Invitee.find({ eventId, ...(view ? inviteesAllowedFilter(view) : { inviteeSetId: null }) }).select('_id');
      if (guests.length === 0) throw fail(404, 'List not found');
      const ids = guests.map((g) => g._id);
      const list = await InviteeSet.create({
        eventId: new mongoose.Types.ObjectId(eventId), sessionId: view ? view._id : null, name: clean, renamed: true, mode: 'APPEND' as any,
        createdBy: mongoose.Types.ObjectId.isValid(actor.userId) ? new mongoose.Types.ObjectId(actor.userId) : undefined, createdByRole: actor.role,
        importedCount: ids.length, memberIds: view ? ids : []
      });
      if (!view) await Invitee.updateMany({ _id: { $in: ids } }, { $set: { inviteeSetId: list._id } });
      return { id: String(list._id), name: clean };
    });
  },

  /** The guests currently in one list, with each guest's delivery state. No tokens, no credentials. */
  async members(actor: Actor, eventId: string, setId: string, page = 1, limit = 50, q = '') {
    await manageableEvent(actor, eventId);
    const sessionView = setId.startsWith('session:') ? setId.slice(8) : null;
    if (!sessionView && setId !== LEGACY_SET && setId !== ALL_SETS && !mongoose.Types.ObjectId.isValid(setId)) throw fail(400, 'Invalid list id');
    if (sessionView && !mongoose.Types.ObjectId.isValid(sessionView)) throw fail(400, 'Invalid list id');
    const eid = new mongoose.Types.ObjectId(eventId);
    const filter: any = { eventId: eid };
    if (sessionView) {
      // a session's guests (whichever uploaded list each came from)
      const sess = await Session.findOne({ _id: sessionView, eventId: eid });
      if (!sess) throw fail(404, 'List not found');
      Object.assign(filter, inviteesAllowedFilter(sess as any));
    } else if (setId !== ALL_SETS) {
      const own: any = setId === LEGACY_SET ? null : await InviteeSet.findOne({ _id: setId, eventId: eid }).select('sessionId memberIds').lean();
      const bound = own?.sessionId ? await Session.findOne({ _id: own.sessionId, eventId: eid }) : null;
      if (own) filter.$and = [listFilter(own), ...(bound ? [inviteesAllowedFilter(bound as any)] : [])];
      else filter.inviteeSetId = setId === LEGACY_SET ? null : new mongoose.Types.ObjectId(setId);
    }
    const term = q.trim().slice(0, 100);
    if (term) {
      const rx = new RegExp(term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
      filter.$or = [{ name: rx }, { email: rx }, { mobile: rx }, { companyName: rx }, { company: rx }];
    }
    const lim = Math.min(Math.max(limit, 1), 100);
    const [guests, total] = await Promise.all([
      Invitee.find(filter).select('name email mobile companyName company guestCount invitationStatus rsvpStatus qrTokenHash inviteeSetId sessionAccess').sort({ name: 1 }).skip((Math.max(page, 1) - 1) * lim).limit(lim).lean<IInvitee[]>(),
      Invitee.countDocuments(filter)
    ]);
    const activity = await loadActivity(eid, guests);
    // the sessions each guest can enter (every session when the guest has no restriction)
    const eventSessions = await Session.find({ eventId: eid }).sort({ 'schedule.start': 1 });
    const sessionNamesOf = (g: any): string[] => eventSessions.filter((sess) => inviteeAllowedInSession(g, sess as any)).map((sess) => sess.name);
    // The "Invitee Dataset" column. One guest can be in several lists (one list per session they were uploaded to), so the answer depends
    // on what is being looked at: one list names itself; a session names that session's lists; "all" names every list the guest is in.
    // Guests added by hand, in no list, are shown as "Manual".
    const lists: any[] = await InviteeSet.find({ eventId: eid, removedAt: null }).select('_id sessionId memberIds').sort({ createdAt: 1, _id: 1 }).lean();
    const listName = lists.length || guests.some((g) => g.inviteeSetId) ? await listNames(eid) : new Map<string, string>();
    const viewedList = lists.find((l) => String(l._id) === setId);
    const datasetOf = (g: any): string => {
      if (viewedList) return listName.get(String(viewedList._id)) || 'Removed list';
      const holding = lists.filter((l) => listHolds(l, g));
      const ofSession = sessionView ? holding.filter((l) => String(l.sessionId || '') === sessionView) : [];
      const named = (ofSession.length ? ofSession : holding).map((l) => listName.get(String(l._id))).filter(Boolean);
      if (named.length) return named.join(', ');
      return g.inviteeSetId ? listName.get(String(g.inviteeSetId)) || 'Removed list' : 'Manual';
    };
    return {
      total, page, limit: lim,
      members: guests.map((g) => {
        const a = activity.get(String(g._id))!;
        return { id: String(g._id), name: g.name, email: g.email || null, mobile: g.mobile || null, company: g.companyName || g.company || null, guestCount: guestLimit(g), delivery: deliveryStateOf(a), rsvpStatus: g.rsvpStatus, checkedIn: a.checkedIn, setId: setKeyOf(g), setName: datasetOf(g), sessions: sessionNamesOf(g), sessionCount: eventSessions.length };
      })
    };
  },

  /** Set-aside guests of one event, apart from the active list. Owner organizer and admin only. */
  async setAside(actor: Actor, eventId: string, opts: { q?: string; page?: number; limit?: number } = {}) {
    const event = await manageableEvent(actor, eventId);
    const eid = new mongoose.Types.ObjectId(eventId);
    const filter: any = { eventId: eid, archivedAt: { $ne: null } };
    if (opts.q?.trim()) {
      const rx = new RegExp(opts.q.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
      filter.$or = [{ name: rx }, { email: rx }, { mobile: rx }];
    }
    const page = Math.max(opts.page || 1, 1), limit = Math.min(Math.max(opts.limit || 50, 1), 100);
    const [guests, total] = await Promise.all([
      Invitee.find(filter).setOptions({ includeArchived: true } as any).select('name email mobile inviteeSetId archivedAt archivedReason supersededBySetId archivedBy archivedByRole').sort({ archivedAt: -1 }).skip((page - 1) * limit).limit(limit).lean<IInvitee[]>(),
      Invitee.countDocuments(filter).setOptions({ includeArchived: true } as any)
    ]);
    const setName = guests.some((g) => g.inviteeSetId || g.supersededBySetId) ? await listNames(eid) : new Map<string, string>();
    const people = await nameMap(guests.map((g) => g.archivedBy));
    return {
      restorable: restoreBlock(event) === null,
      notRestorableReason: restoreBlock(event),
      total, page, limit,
      guests: guests.map((g) => ({
        id: String(g._id), name: g.name, email: g.email || null, mobile: g.mobile || null,
        fromSet: { id: g.inviteeSetId ? String(g.inviteeSetId) : LEGACY_SET, name: g.inviteeSetId ? setName.get(String(g.inviteeSetId)) || 'Removed list' : 'Manual' },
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
  async restore(actor: Actor, eventId: string, inviteeIds: string[]) {
    const event = await manageableEvent(actor, eventId);
    const blocked = restoreBlock(event);
    if (blocked) throw fail(409, blocked, 'EVENT_NOT_ACTIVE');
    const ids = [...new Set(inviteeIds.map(String))];
    if (ids.length === 0 || ids.length > 200 || ids.some((i) => !mongoose.Types.ObjectId.isValid(i))) throw fail(400, 'Choose between 1 and 200 valid guests');

    return withEventLock(eventId, async () => {
      const eid = new mongoose.Types.ObjectId(eventId);
      const active = await Invitee.find({ eventId: eid }).select('name email mobile').lean<IInvitee[]>();
      const byEmail = new Map<string, IInvitee>(), byMobile = new Map<string, IInvitee>();
      const index = (g: IInvitee) => { if (g.email) byEmail.set(g.email.toLowerCase(), g); const m = mobileKey(g.mobile); if (m) byMobile.set(m, g); };
      active.forEach(index);
      const results: Array<{ id: string; status: 'RESTORED' | 'ALREADY_ACTIVE' | 'DUPLICATE_ACTIVE' | 'NOT_FOUND'; conflictsWith?: { id: string; name: string; matchedOn: 'email' | 'mobile' } }> = [];
      const auditBase = { actorId: actor.userId, actorRole: actor.role, eventId, organizerId: event.organizerId, entityType: 'Invitee' };

      for (const id of ids) {
        const g: any = await Invitee.findOne({ _id: id, eventId: eid }).setOptions({ includeArchived: true } as any);
        if (!g) { results.push({ id, status: 'NOT_FOUND' }); continue; }
        if (!g.archivedAt) { results.push({ id, status: 'ALREADY_ACTIVE' }); continue; }
        const emailHit = g.email ? byEmail.get(String(g.email).toLowerCase()) : undefined;
        const mobileHit = mobileKey(g.mobile) ? byMobile.get(mobileKey(g.mobile)) : undefined;
        const hit = emailHit || mobileHit;
        if (hit) {
          const conflictsWith = { id: String((hit as any)._id), name: hit.name, matchedOn: (emailHit ? 'email' : 'mobile') as 'email' | 'mobile' };
          results.push({ id, status: 'DUPLICATE_ACTIVE', conflictsWith });
          await auditLogService.record({ ...auditBase, action: 'INVITEE_RESTORE_CONFLICT', entityId: id, status: 'FAILED', description: 'Restoration refused: an active guest has the same email or mobile', metadata: { reason: 'DUPLICATE_ACTIVE', matchedOn: conflictsWith.matchedOn, conflictingInviteeId: conflictsWith.id } });
          continue;
        }
        const snapshot = { archivedAt: g.archivedAt, reason: g.archivedReason, supersededBySetId: g.supersededBySetId || null, archivedBy: g.archivedBy || null, archivedByRole: g.archivedByRole || null };
        const now = new Date();
        let done;
        try {
          done = await Invitee.updateOne(
            { _id: g._id, archivedAt: { $ne: null } },
            {
              $set: { archivedAt: null, supersededBySetId: null, archivedBy: null, archivedByRole: null, restoredAt: now, restoredBy: actor.userId },
              $unset: { archivedReason: '' },
              $push: { setAsideHistory: { ...snapshot, restoredAt: now, restoredBy: new mongoose.Types.ObjectId(actor.userId) } }
            }
          );
        } catch (e: any) {
          // The database's unique indexes (one active guest per event email / phone) refused it: someone else holds that
          // email or number right now, whichever instance put them there. The archived record is untouched.
          if (e?.code !== 11000) throw e;
          const rival = (await Invitee.find({ eventId: eid, _id: { $ne: g._id }, $or: [...(g.email ? [{ email: String(g.email).toLowerCase() }] : []), ...(g.mobile ? [{ mobileKey: mobileKey(g.mobile) }] : [])] }).limit(1).lean())[0] as any;
          const conflictsWith = { id: String(rival?._id || ''), name: rival?.name || 'another guest', matchedOn: (g.email && rival?.email === String(g.email).toLowerCase() ? 'email' : 'mobile') as 'email' | 'mobile' };
          results.push({ id, status: 'DUPLICATE_ACTIVE', conflictsWith });
          await auditLogService.record({ ...auditBase, action: 'INVITEE_RESTORE_CONFLICT', entityId: id, status: 'FAILED', description: 'Restoration refused by the database: an active guest has the same email or mobile', metadata: { reason: 'DUPLICATE_ACTIVE', matchedOn: conflictsWith.matchedOn, conflictingInviteeId: conflictsWith.id, enforcedBy: 'database' } });
          continue;
        }
        if (done.modifiedCount !== 1) { results.push({ id, status: 'ALREADY_ACTIVE' }); continue; }
        index(g);
        results.push({ id, status: 'RESTORED' });
        // the guest is back in their list: it counts again, and a list that had left Uploaded lists returns with them
        if (g.inviteeSetId) await InviteeSet.updateOne({ _id: g.inviteeSetId }, { $inc: { importedCount: 1 }, $set: { removedAt: null, removedBy: null } });
        await auditLogService.record({ ...auditBase, action: 'INVITEE_RESTORED', entityId: id, description: 'Set-aside guest restored to the active list as Not Sent', metadata: { setId: g.inviteeSetId ? String(g.inviteeSetId) : LEGACY_SET, wasSetAsideAt: snapshot.archivedAt, reason: snapshot.reason } });
      }
      const count = (s: string) => results.filter((r) => r.status === s).length;
      return { restored: count('RESTORED'), alreadyActive: count('ALREADY_ACTIVE'), refused: count('DUPLICATE_ACTIVE'), notFound: count('NOT_FOUND'), results };
    });
  }
};

/** Why guests cannot be restored for this event right now, or null. */
export function restoreBlock(event: { status?: string; closedAt?: Date | null; schedule?: { end?: Date | string | null } | null }): string | null {
  if (event.status === EventStatus.CANCELLED) return 'Guests cannot be restored for a cancelled event.';
  if (event.status === EventStatus.COMPLETED || event.closedAt || eventHasEnded(event)) return 'Guests cannot be restored for a completed event.';
  return null;
}
