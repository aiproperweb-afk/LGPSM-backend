import mongoose from 'mongoose';
import { alertService } from './alert.service';
import { CheckIn, CheckInMethod, ICheckIn } from '../models/CheckIn';
import { Event, EventStatus } from '../models/Event';
import { Invitee, IInvitee, RsvpStatus } from '../models/Invitee';
import { Session, AccessControl } from '../models/Session';
import { User, Role } from '../models/User';
import { SystemUserAssignment } from '../models/SystemUserAssignment';
import { checkInRepository } from '../repositories/checkIn.repository';
import { hashToken } from '../utils/invitation.util';
import { Invitation } from '../models/Invitation';
import { CredentialEvent } from '../models/CredentialEvent';
import { parseInvitationQrPayload } from '../utils/qrPayload';
import { inviteeAllowedInSession } from '../utils/sessionAccess';
import { clock } from '../utils/clock';
import { admissionState, effectiveAdmission, formatAdmissionTime, sessionAdmission } from '../utils/admissionWindow';
import { guestLimit } from '../utils/guestCount';
import { normalizePhoneNumber } from './whatsapp.service';
import { CardNumber } from '../models/CardNumber';
import { formatCardNumber } from './cardNumber.service';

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
} as const;

let transactionSupport: Promise<boolean> | undefined;
/** Transactions need a replica set / sharded cluster; a standalone mongod rejects them. Asked once per process. */
function supportsTransactions(): Promise<boolean> {
  transactionSupport ??= (async () => {
    try {
      const hello: any = await mongoose.connection.db!.admin().command({ hello: 1 });
      return !!(hello.setName || hello.msg === 'isdbgrid');
    } catch {
      return false;
    }
  })();
  return transactionSupport;
}

/** How many people an attendance record has let in */
const admittedOn = (record: { scanCount?: number | null }): number => record.scanCount ?? 1;

/** Everyone the pass admits is already in. The code is the one the scanners know; the counts let them say it clearly. */
const guestLimitReached = (code: 'ONLY_ONCE_VIOLATION' | 'DUPLICATE_CHECKIN', invitee: IInvitee, record: ICheckIn) =>
  Object.assign(new Error(code), { guestCount: guestLimit(invitee), admitted: admittedOn(record) });

export interface ScanCheckInDto {
  qrCode: string;
  eventId?: string;
  sessionId?: string;
}

export interface ManualCheckInDto {
  eventId: string;
  inviteeId?: string;
  email?: string;
  mobile?: string;
  cardNumber?: string;
  sessionId?: string;
}

export interface GetCheckInsOptions {
  sessionId?: string;
  checkInMethod?: string;
  page?: number;
  limit?: number;
}

/** A time-based refusal that carries the window so the response can say when check-in opens or closed. */
export class AdmissionError extends Error {
  constructor(public code: string, public opensAt: Date, public closesAt: Date) {
    super(code);
  }
  /** Staff-facing sentence; times are written in the platform timezone */
  describe(): string {
    switch (this.code) {
      case 'ADMISSION_NOT_OPEN': return `Check-in has not opened yet. It opens on ${formatAdmissionTime(this.opensAt)}.`;
      case 'SESSION_NOT_OPEN': return `Check-in for this session has not opened yet. It opens on ${formatAdmissionTime(this.opensAt)}.`;
      case 'SESSION_CLOSED': return `Check-in for this session ended on ${formatAdmissionTime(this.closesAt)}.`;
      case 'CREDENTIAL_EXPIRED': return `This access pass has expired. Event admission ended on ${formatAdmissionTime(this.closesAt)}.`;
      default: return `Event admission has ended. It closed on ${formatAdmissionTime(this.closesAt)}.`;
    }
  }
}

export const checkInService = {
  /**
   * Processes a QR scan check-in attempt.
   * Validates QR payload, token hash lookup, staff assignment, RSVP eligibility, and session access rules.
   */
  async scanCheckIn(actor: { userId: string; role: Role }, dto: ScanCheckInDto) {
    const parsed = parseInvitationQrPayload(dto.qrCode);
    if (!parsed.ok) {
      throw new Error(QR_REJECTIONS[parsed.reason]);
    }

    // The server clock decides every time-based rule; the device's clock is never consulted
    const now = clock.now();

    // When the scanner names the event, who may act and what state the event is in are settled before the pass is
    // looked at, so a stranger or a closed door learns nothing about the credential.
    // (The pass is looked up at the same moment, to save a round trip to the database at the door; its result is only used after
    // the actor and the event have been accepted, so nothing about it is revealed to someone who is not allowed.)
    const tokenHash = hashToken(parsed.token);
    const [checked, invitee] = await Promise.all([
      dto.eventId ? this.validateActorAndEvent(actor, dto.eventId) : Promise.resolve(null),
      Invitee.findOne({ qrTokenHash: tokenHash }),
    ]);
    let context = checked;
    if (context) this.assertEventAdmitting(context.event, now, true);
    if (!invitee) {
      // A token from an earlier send/resend is replaced by the newest one
      const superseded = (await Invitation.exists({ tokenHash })) || (await CredentialEvent.exists({ tokenHash }));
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

    return this.admit({ actor, event, assignment, invitee, sessionId: dto.sessionId, method: CheckInMethod.QR, now });
  },

  async manualCheckIn(actor: { userId: string; role: Role }, dto: ManualCheckInDto) {
    if (!dto.eventId) {
      throw new Error('EVENT_ID_REQUIRED');
    }

    const now = clock.now();
    const { event, assignment } = await this.validateActorAndEvent(actor, dto.eventId);
    this.assertEventAdmitting(event, now, false);

    let invitee: IInvitee | null = null;
    if (dto.cardNumber) {
      // the number names one pass, so it admits only while that pass is the guest's current one, exactly like its QR code
      const card = await CardNumber.findOne({ eventId: dto.eventId, number: formatCardNumber(Number(dto.cardNumber.replace(/\D/g, ''))) }).lean();
      if (!card) throw new Error('CARD_NUMBER_NOT_FOUND');
      invitee = await Invitee.findOne({ eventId: dto.eventId, qrTokenHash: card.tokenHash });
      if (!invitee) throw new Error('CARD_NUMBER_SUPERSEDED');
    } else if (dto.inviteeId) {
      invitee = await Invitee.findOne({ _id: dto.inviteeId, eventId: dto.eventId });
    } else if (dto.email) {
      invitee = await Invitee.findOne({ eventId: dto.eventId, email: dto.email.trim().toLowerCase() });
    } else if (dto.mobile) {
      // the number as staff typed it, or the same number in any other format (the stored comparison key)
      invitee = await Invitee.findOne({ eventId: dto.eventId, $or: [{ mobile: dto.mobile.trim() }, { mobileKey: normalizePhoneNumber(dto.mobile) || dto.mobile.trim() }] });
    }

    if (!invitee) {
      throw new Error('INVITEE_NOT_FOUND');
    }

    return this.admit({ actor, event, assignment, invitee, sessionId: dto.sessionId, method: CheckInMethod.MANUAL, now });
  },

  /**
   * Steps 5-8 shared by QR and manual entry. Everything that can refuse runs before the single write, and the write
   * itself is guarded by the unique {event, invitee, session} index, so two scans racing each other produce one
   * attendance record and one refusal.
   */
  async admit(args: { actor: { userId: string; role: Role }; event: any; assignment: any; invitee: IInvitee; sessionId?: string; method: CheckInMethod; now: Date }) {
    const { actor, event, assignment, invitee, sessionId, method, now } = args;
    const eventId = String(event._id);

    if (invitee.credentialRevokedAt) {
      throw new Error('CREDENTIAL_REVOKED');
    }

    // Staff limited to certain sessions must say which one: leaving it out would otherwise be an event-wide entry that
    // skips the restriction.
    if (actor.role === Role.SYSTEM_USER && assignment?.sessionIds?.length > 0 && !sessionId) {
      throw new Error('SESSION_REQUIRED');
    }
    if (sessionId) {
      await this.validateStaffSessionAccess(actor, assignment, sessionId);
    }

    await this.validateInviteeEligibility(invitee, event);

    let session: any = null;
    let existing: ICheckIn | null = null;
    // "No restriction": the pass can be scanned again, for as long as the session (or the event) is open
    let unlimited = false;
    if (sessionId) {
      session = await this.validateSessionAndRules(invitee, eventId, sessionId, now, event);
      existing = session._existingCheckIn;
      unlimited = session.accessControl === AccessControl.NO_RESTRICTION;
    } else {
      // An entry without a session follows the sessions' own setting: all "No restriction" re-enters freely, all "Only once" counts the
      // pass's guests; a mix of the two has no single rule, so the scan has to say which session it is for.
      const settings = (await Session.find({ eventId }).select('accessControl').lean()).map((x: any) => x.accessControl === AccessControl.NO_RESTRICTION);
      if (settings.length && settings.some(Boolean) && !settings.every(Boolean)) throw new Error('SESSION_REQUIRED_MIXED');
      unlimited = settings.length > 0 && settings.every(Boolean);
      existing = await checkInRepository.findEventWideCheckIn((invitee._id as any).toString(), eventId);
      if (existing && !unlimited && admittedOn(existing) >= guestLimit(invitee)) throw guestLimitReached('DUPLICATE_CHECKIN', invitee, existing);
    }
    const qr = method === CheckInMethod.QR;
    const full = sessionId ? 'ONLY_ONCE_VIOLATION' : 'DUPLICATE_CHECKIN';

    // The pass already let someone in here: the next person of the same invitation is counted on that record
    if (existing) return this.admitAnother({ actor, event, existing, invitee, session, now, qr, full, unlimited });

    let checkIn: ICheckIn;
    try {
      checkIn = await this.commitAdmission(event, {
        eventId: new mongoose.Types.ObjectId(eventId),
        inviteeId: invitee._id as any,
        sessionId: sessionId ? new mongoose.Types.ObjectId(sessionId) : null,
        checkInMethod: method,
        checkedInBy: new mongoose.Types.ObjectId(actor.userId),
        checkInAt: now
      }, now, qr);
    } catch (e: any) {
      // two first scans of the same pass at the same instant: the loser is counted on the winner's record, if there is room
      if (e?.code === 11000) {
        const winner = sessionId
          ? await checkInRepository.findByInviteeAndSession((invitee._id as any).toString(), String(sessionId))
          : await checkInRepository.findEventWideCheckIn((invitee._id as any).toString(), eventId);
        if (winner) return this.admitAnother({ actor, event, existing: winner, invitee, session, now, qr, full, unlimited });
      }
      throw e;
    }

    this.announceArrival(actor, event);
    return this.formatCheckInResponse(checkIn, invitee, session);
  },

  /** The organizer and the administrators are told as guests arrive (a running count, never one notice per scan) */
  announceArrival(actor: { userId: string }, event: any) {
    void (async () => {
      const staff: any = await User.findById(actor.userId).select('fullName').lean();
      await alertService.guestCheckedIn(event as any, staff?.fullName || 'a staff member');
    })().catch(() => undefined);
  },

  /**
   * The one place a new attendance record is written (see `gated`).
   */
  async commitAdmission(event: any, data: Partial<ICheckIn>, now: Date, qr: boolean): Promise<ICheckIn> {
    return this.gated(event, now, qr, {
      write: async (session) => (session ? (await CheckIn.create([data], { session }))[0] : checkInRepository.create(data)),
      undo: async (created) => { await CheckIn.deleteOne({ _id: created._id }); }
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
   */
  async gated<T>(event: any, now: Date, qr: boolean, op: { write: (session?: mongoose.ClientSession) => Promise<T>; undo: (written: T) => Promise<void> }): Promise<T> {
    const eventId = event._id;
    const refuseClosed = async (session?: mongoose.ClientSession): Promise<never> => {
      const fresh: any = await Event.findById(eventId).session(session ?? null);
      this.assertEventAdmitting(fresh ?? event, now, qr);
      throw new Error('EVENT_NOT_PUBLISHED');
    };

    if (await supportsTransactions()) {
      const session = await mongoose.startSession();
      try {
        let written: T | undefined;
        await session.withTransaction(async () => {
          const gate: any = await Event.findOneAndUpdate({ _id: eventId, status: EventStatus.PUBLISHED }, { $inc: { admissionSeq: 1 } }, { new: true, session, timestamps: false });
          if (!gate) await refuseClosed(session);
          // the window is judged on the event exactly as this transaction sees it (it may have just been changed)
          this.assertEventAdmitting(gate, now, qr);
          written = await op.write(session);
        });
        return written as T;
      } finally {
        await session.endSession();
      }
    }

    const claimed = await Event.updateOne({ _id: eventId, status: EventStatus.PUBLISHED }, { $inc: { admissionSeq: 1 } }, { timestamps: false });
    if (!claimed.matchedCount) await refuseClosed();
    const written = await op.write();
    const stillOpen = await Event.exists({ _id: eventId, status: EventStatus.PUBLISHED });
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
  assertEventAdmitting(event: any, now: Date, qr: boolean) {
    if (event.status === EventStatus.CANCELLED) throw new Error('EVENT_CANCELLED');
    if (event.status === EventStatus.COMPLETED) throw new Error('EVENT_COMPLETED');
    if (event.status !== EventStatus.PUBLISHED) throw new Error('EVENT_NOT_PUBLISHED');
    const window = effectiveAdmission(event);
    if (!window) return; // an event without usable times is not time-gated
    const state = admissionState(window, now);
    if (state === 'NOT_OPEN') throw new AdmissionError('ADMISSION_NOT_OPEN', window.opensAt, window.closesAt);
    if (state === 'CLOSED') throw new AdmissionError(qr ? 'CREDENTIAL_EXPIRED' : 'ADMISSION_CLOSED', window.opensAt, window.closesAt);
  },

  async getCheckIns(actor: { userId: string; role: Role }, eventId: string, options: GetCheckInsOptions) {
    const { assignment } = await this.validateActorAndEvent(actor, eventId);

    const page = options.page && options.page > 0 ? options.page : 1;
    const limit = options.limit && options.limit > 0 ? Math.min(options.limit, 1000) : 20;
    const skip = (page - 1) * limit;

    let allowedSessionIds: string[] | undefined = undefined;

    if (actor.role === Role.SYSTEM_USER && assignment) {
      if (assignment.sessionIds && assignment.sessionIds.length > 0) {
        allowedSessionIds = assignment.sessionIds.map((id: any) => id.toString());
      }
    }

    if (options.sessionId) {
      if (actor.role === Role.SYSTEM_USER && allowedSessionIds && !allowedSessionIds.includes(options.sessionId)) {
        throw new Error('STAFF_SESSION_FORBIDDEN');
      }
    }

    const records = await checkInRepository.findEventCheckIns(eventId, {
      sessionId: options.sessionId,
      checkInMethod: options.checkInMethod,
      allowedSessionIds,
      skip,
      limit
    });

    const total = await checkInRepository.countEventCheckIns(eventId, {
      sessionId: options.sessionId,
      checkInMethod: options.checkInMethod,
      allowedSessionIds
    });

    const sanitizedRecords = records.map(record => {
      const invitee = record.inviteeId as any;
      const session = record.sessionId as any;
      const checkedInBy = record.checkedInBy as any;

      return {
        _id: record._id,
        eventId: record.eventId,
        checkInMethod: record.checkInMethod,
        checkInAt: record.checkInAt,
        admitted: admittedOn(record),
        scanCount: admittedOn(record),
        guestCount: invitee ? guestLimit(invitee) : 1,
        lastScanAt: record.lastScanAt ?? null,
        invitee: invitee ? {
          _id: invitee._id,
          name: invitee.name,
          email: invitee.email,
          mobile: invitee.mobile,
          dietaryPreference: invitee.dietaryPreference,
          rsvpStatus: invitee.rsvpStatus,
          guestCount: guestLimit(invitee)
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
  async validateActorAndEvent(actor: { userId: string; role: Role }, eventId: string) {
    // the staff assignment is read together with the event (one round trip); it is only used once the event is known to exist
    const [event, staffAssignment] = await Promise.all([
      Event.findById(eventId),
      actor.role === Role.SYSTEM_USER ? SystemUserAssignment.findOne({ userId: actor.userId, eventId }) : Promise.resolve(null),
    ]);
    if (!event) {
      throw new Error('EVENT_NOT_FOUND');
    }

    let assignment: any = null;

    if (actor.role === Role.ADMIN) {
      return { event, assignment: null };
    }

    if (actor.role === Role.ORGANIZER) {
      if (event.organizerId.toString() !== actor.userId) {
        throw new Error('FORBIDDEN');
      }
      return { event, assignment: null };
    }

    if (actor.role === Role.SYSTEM_USER) {
      assignment = staffAssignment;
      if (!assignment) {
        throw new Error('STAFF_EVENT_FORBIDDEN');
      }
      return { event, assignment };
    }

    throw new Error('FORBIDDEN');
  },

  async validateStaffSessionAccess(actor: { userId: string; role: Role }, assignment: any, sessionId: string) {
    if (actor.role === Role.SYSTEM_USER && assignment) {
      if (assignment.sessionIds && assignment.sessionIds.length > 0) {
        const hasSession = assignment.sessionIds.some((id: any) => id.toString() === sessionId);
        if (!hasSession) {
          throw new Error('STAFF_SESSION_FORBIDDEN');
        }
      }
    }
  },

  async validateInviteeEligibility(invitee: IInvitee, event: any) {
    if (event.rsvp && event.rsvp.enabled) {
      if (invitee.rsvpStatus === RsvpStatus.DECLINED && !event.rsvp.allowDeclined) {
        throw new Error('RSVP_DECLINED');
      }
      if (invitee.rsvpStatus === RsvpStatus.PENDING && !event.rsvp.allowNotResponded && !event.rsvp.allowAllInvited) {
        throw new Error('RSVP_PENDING');
      }
    }
  },

  async validateSessionAndRules(invitee: IInvitee, eventId: string, sessionId: string, now: Date = clock.now(), event?: any) {
    const session = await Session.findOne({ _id: sessionId, eventId });
    if (!session) {
      throw new Error('SESSION_NOT_FOUND');
    }

    // Nobody is checked in to a session before it starts or after it ends (on top of the event's own window)
    const own = sessionAdmission(session as any, event);
    if (own) {
      const state = admissionState(own, now);
      if (state === 'NOT_OPEN') throw new AdmissionError('SESSION_NOT_OPEN', own.opensAt, own.closesAt);
      if (state === 'CLOSED') throw new AdmissionError('SESSION_CLOSED', own.opensAt, own.closesAt);
    }

    // Invitee session permissions (sessions that keep another session's invitees use that list)
    if (!inviteeAllowedInSession(invitee, session)) {
      throw new Error('INVITEE_SESSION_DENIED');
    }

    // A pass admits as many people as its "No of Guests", in each session, whatever the session's access control. Further people are
    // counted by the caller on the same attendance record, never as a second record.
    const existingSessionCheckIn = await checkInRepository.findByInviteeAndSession((invitee._id as any).toString(), sessionId);

    if (existingSessionCheckIn && session.accessControl !== AccessControl.NO_RESTRICTION && admittedOn(existingSessionCheckIn) >= guestLimit(invitee)) {
      throw guestLimitReached('ONLY_ONCE_VIOLATION', invitee, existingSessionCheckIn);
    }

    // "Consider access session validation on other session access" is configured on the primary
    // (first) session: when enabled, guests must have checked in to it before entering other sessions.
    const primary = await Session.findOne({ eventId }).sort({ _id: 1 });
    if (primary && String(primary._id) !== String(session._id) && primary.validateAgainstOtherSessions) {
      const primaryCheckIn = await checkInRepository.findByInviteeAndSession((invitee._id as any).toString(), String(primary._id));
      if (!primaryCheckIn) {
        throw new Error('PRIMARY_SESSION_CHECKIN_REQUIRED');
      }
    }

    return Object.assign(session, { _existingCheckIn: existingSessionCheckIn });
  },

  /** One more person of the same invitation: counted on the existing record, never beyond the pass's number of guests */
  async admitAnother(args: { actor: { userId: string }; event: any; existing: ICheckIn; invitee: IInvitee; session: any; now: Date; qr: boolean; full: 'ONLY_ONCE_VIOLATION' | 'DUPLICATE_CHECKIN'; unlimited?: boolean }) {
    const { actor, event, existing, invitee, session, now, qr, full, unlimited } = args;
    const limit = guestLimit(invitee);
    const updated = await this.gated<ICheckIn | null>(event, now, qr, {
      // the limit is part of the update's condition, so scans racing each other can never admit one person too many
      write: (tx) => CheckIn.findOneAndUpdate(
        { _id: existing._id, ...(unlimited ? {} : { $expr: { $lt: [{ $ifNull: ['$scanCount', 1] }, limit] } }) },
        [{ $set: { scanCount: { $add: [{ $ifNull: ['$scanCount', 1] }, 1] }, lastScanAt: now } }],
        { new: true, session: tx }
      ),
      undo: async (written) => { if (written) await CheckIn.updateOne({ _id: existing._id }, { $inc: { scanCount: -1 } }); }
    });
    if (!updated) throw guestLimitReached(full, invitee, await CheckIn.findById(existing._id) ?? existing);
    this.announceArrival(actor, event);
    return { ...this.formatCheckInResponse(updated, invitee, session), reEntry: true };
  },

  formatCheckInResponse(checkIn: ICheckIn, invitee: IInvitee, session: any) {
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
        guestCount: guestLimit(invitee)
      },
      // how many of the pass's people have entered here, and how many may still
      admitted: admittedOn(checkIn),
      scanCount: admittedOn(checkIn),
      guestCount: guestLimit(invitee),
      remaining: Math.max(0, guestLimit(invitee) - admittedOn(checkIn)),
      session: session ? {
        _id: session._id,
        name: session.name,
        schedule: session.schedule
      } : null
    };
  }
};
