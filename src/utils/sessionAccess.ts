import { InviteeSource } from '../models/Session';

interface SessionLike {
  _id: unknown;
  inviteeSource?: string;
  sourceSessionId?: unknown;
}

interface InviteeLike {
  sessionAccess?: { sessionId: unknown; allowed?: boolean }[];
}

// A session that keeps the same invitees as another session ("COPY_SESSION") has no invitee list of
// its own: access is decided by the source session's list.
export function accessSessionIdFor(session: SessionLike): string {
  if (session.inviteeSource === InviteeSource.COPY_SESSION && session.sourceSessionId) {
    return String(session.sourceSessionId);
  }
  return String(session._id);
}

// Invitees without explicit session rules may attend every session
export function inviteeAllowedInSession(invitee: InviteeLike, session: SessionLike): boolean {
  if (!invitee.sessionAccess || invitee.sessionAccess.length === 0) return true;
  const target = accessSessionIdFor(session);
  const entry = invitee.sessionAccess.find((sa) => String(sa.sessionId) === target);
  return !!entry && entry.allowed !== false;
}

/**
 * A guest's session rules after a change to SOME sessions: every session not named keeps what it had. A guest with no written rules
 * attends every session, so nothing needs writing when access is only given; before access is taken away their rules are written out.
 */
export function mergeSessionAccess(
  current: { sessionId: unknown; allowed?: boolean }[] | undefined,
  changes: { sessionId: string; allowed: boolean }[],
  eventSessions: SessionLike[]
): { sessionId: string; allowed: boolean }[] {
  const rules = new Map<string, boolean>();
  if (current && current.length > 0) {
    current.forEach((a) => rules.set(String(a.sessionId), a.allowed !== false));
  } else {
    if (changes.every((c) => c.allowed)) return [];
    eventSessions.forEach((s) => rules.set(accessSessionIdFor(s), true));
  }
  changes.forEach((c) => rules.set(c.sessionId, c.allowed));
  return Array.from(rules, ([sessionId, allowed]) => ({ sessionId, allowed }));
}

// MongoDB filter for invitees allowed into a session (used for counts)
export function inviteesAllowedFilter(session: SessionLike) {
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
export const inSomeSessionFilter = () => ({
  $or: [{ 'sessionAccess.0': { $exists: false } }, { sessionAccess: { $elemMatch: { allowed: { $ne: false } } } }],
});
