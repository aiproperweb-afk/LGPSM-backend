import crypto from 'crypto';
import mongoose from 'mongoose';
import { Invitation, DeliveryChannel, InvitationDeliveryStatus } from '../models/Invitation';
import { InvitationJob, InvitationJobResult } from '../models/InvitationJob';
import { invitationService, SEND_PAUSED, SendRun } from './invitation.service';

const SAVE_EVERY_MS = 1_000;
const QUIET_MS = 45_000; // no sign of life for this long: the server doing it is gone
const MOST_STARTS = 20;
const me = crypto.randomUUID();

type Kind = 'SEND' | 'RESEND';
interface Request { kind: Kind; eventId: string; user: { userId: string; role: string }; ids: string[]; channel?: DeliveryChannel; payLater?: boolean }

const running = new Map<string, Promise<void>>();
let paused = false;

const compact = (r: any): InvitationJobResult => ({
  inviteeId: r.inviteeId, invitationId: r.invitationId, status: r.status === 'SENT' || r.status === 'FAILED' ? r.status : 'SKIPPED',
  failureReason: r.failureReason, emailStatus: r.emailStatus, whatsappStatus: r.whatsappStatus
});

/** Writes outcomes down about once a second, all that came in together, and shows the server is still at it */
function recorder(jobId: unknown) {
  let waiting: InvitationJobResult[] = [];
  let saved = Date.now();
  let writing: Promise<void> = Promise.resolve();
  const save = () => (writing = writing.then(async () => {
    const batch = waiting;
    if (!batch.length && Date.now() - saved < QUIET_MS / 4) return;
    waiting = [];
    try {
      await InvitationJob.updateOne({ _id: jobId as never, owner: me }, { $set: { aliveAt: new Date() }, ...(batch.length ? { $push: { results: { $each: batch } } } : {}) });
      saved = Date.now();
    } catch (e: any) {
      waiting = [...batch, ...waiting]; // the database was away for a moment: kept for the next round
      console.error('Send progress not saved:', e?.message);
    }
  }));
  const timer = setInterval(() => void save(), SAVE_EVERY_MS);
  timer.unref();
  return { add: (r: any) => { waiting.push(compact(r)); }, stop: async () => { clearInterval(timer); await save(); if (waiting.length) await save(); } };
}

const run = (r: Request, options: SendRun) => r.kind === 'SEND'
  ? invitationService.sendInvitations(r.eventId, r.user, r.ids, r.channel || DeliveryChannel.EMAIL, { ...options, payLater: r.payLater })
  : invitationService.resendInvitations(r.eventId, r.user, r.ids, r.channel, { ...options, payLater: r.payLater });

async function finish(jobId: unknown, work: Promise<unknown>, record: ReturnType<typeof recorder>) {
  let failure: any;
  try { await work; } catch (e) { failure = e; }
  await record.stop();
  if (failure?.message === SEND_PAUSED) {
    // this server is shutting down: whoever looks next carries on at once
    await InvitationJob.updateOne({ _id: jobId as never, owner: me }, { $set: { aliveAt: new Date(0) } });
    return;
  }
  if (failure) console.error('Sending stopped:', failure?.message);
  const ENDED: Record<string, string> = { EVENT_CANCELLED: 'The event was cancelled, so the remaining invitations were not sent.', EVENT_ENDED: 'The event is over, so the remaining invitations were not sent.' };
  await InvitationJob.updateOne({ _id: jobId as never, owner: me }, { $set: { status: failure ? 'FAILED' : 'DONE', finishedAt: new Date(), ...(failure ? { message: ENDED[failure?.message] || 'Some invitations could not be sent. Please send them again.' } : {}) } });
}

const track = (jobId: unknown, work: Promise<void>) => {
  const key = String(jobId);
  running.set(key, work.catch((e) => console.error('Send job failed:', e?.message)).finally(() => { running.delete(key); }));
};

export const invitationJobService = {
  /**
   * Starts sending and answers as soon as it is certain that it may go ahead: the same checks as a send that is waited for (the event, the
   * guests, the payment) are made first, and their refusals are thrown to the caller. Nothing is sent before the job is stored.
   */
  start(request: Request): Promise<{ id: string; total: number }> {
    return new Promise((resolve, reject) => {
      const jobId = new mongoose.Types.ObjectId();
      const record = recorder(jobId);
      let started = false;
      const work = run(request, {
        paused: () => paused,
        onOutcome: record.add,
        onReady: async (total) => {
          await InvitationJob.create({ _id: jobId, eventId: request.eventId, userId: request.user.userId, userRole: request.user.role, kind: request.kind, channel: request.channel, ids: request.ids, owner: me });
          started = true;
          track(jobId, finish(jobId, work, record));
          resolve({ id: String(jobId), total });
        }
      });
      work.catch((e) => { if (!started) { void record.stop(); reject(e); } });
    });
  },

  /** How a send is going; its per-guest outcomes are included once it has finished */
  async progress(eventId: string, user: { userId: string; role: string }, jobId?: string) {
    const mine = { eventId, ...(user.role === 'ADMIN' ? {} : { userId: new mongoose.Types.ObjectId(user.userId) }) };
    if (jobId && !mongoose.Types.ObjectId.isValid(jobId)) return null;
    const [job]: any[] = await InvitationJob.aggregate([
      { $match: { ...mine, eventId: new mongoose.Types.ObjectId(eventId), ...(jobId ? { _id: new mongoose.Types.ObjectId(jobId) } : { status: 'RUNNING' }) } },
      { $sort: { createdAt: -1 } }, { $limit: 1 },
      { $project: {
        kind: 1, channel: 1, status: 1, message: 1, createdAt: 1, finishedAt: 1, total: { $size: '$ids' }, done: { $size: '$results' },
        ...Object.fromEntries([['sent', 'SENT'], ['failed', 'FAILED'], ['skipped', 'SKIPPED']].map(([k, s]) => [k, { $size: { $filter: { input: '$results', cond: { $eq: ['$$this.status', s] } } } }])),
        results: { $cond: [{ $eq: ['$status', 'RUNNING'] }, '$$REMOVE', '$results'] }
      } }
    ]);
    if (!job) return null;
    const { _id, sent, failed, skipped, ...rest } = job;
    return { id: String(_id), ...rest, summary: { sent, failed, skipped } };
  },

  /** Carries on with sends whose server stopped. Taking one over is a single step in the database, so only one server ever does. */
  async resumeAll() {
    while (!paused) {
      const job: any = await InvitationJob.findOneAndUpdate(
        { status: 'RUNNING', aliveAt: { $lt: new Date(Date.now() - QUIET_MS) }, _id: { $nin: [...running.keys()] as never[] } },
        { $set: { owner: me, aliveAt: new Date() }, $inc: { starts: 1 } }, { returnDocument: 'after' }
      ).lean();
      if (!job) return;
      track(job._id, this.resume(job));
    }
  },

  async resume(job: any) {
    const record = recorder(job._id);
    const idOf = (r: any) => String(job.kind === 'SEND' ? r.inviteeId : r.invitationId);
    const done = new Set<string>(job.results.map(idOf));
    let left: string[] = job.ids.map(String).filter((id: string) => !done.has(id));
    const before: any[] = [...job.results];
    if (job.kind === 'SEND' && left.length) {
      // delivered in the server's last second, before it could be written down here
      const delivered: any[] = await Invitation.find({ eventId: job.eventId, inviteeId: { $in: left }, status: InvitationDeliveryStatus.SENT, sentAt: { $gte: job.createdAt } }).select('inviteeId status emailStatus whatsappStatus').lean();
      for (const d of delivered) { const r = { inviteeId: d.inviteeId, status: 'SENT', emailStatus: d.emailStatus, whatsappStatus: d.whatsappStatus }; before.push(r); record.add(r); done.add(String(d.inviteeId)); }
      left = left.filter((id) => !done.has(id));
    }
    const work = !left.length ? Promise.resolve()
      : job.starts > MOST_STARTS ? Promise.reject(new Error('TOO_MANY_STARTS'))
      // what it costs was settled when it started
      : run({ kind: job.kind, eventId: String(job.eventId), user: { userId: String(job.userId), role: job.userRole }, ids: left, channel: job.channel }, { settled: true, before, paused: () => paused, onOutcome: record.add });
    await finish(job._id, work, record);
  },

  /** Shutting down: the guests being sent to right now are finished, the rest are left for the next server */
  async pause() {
    paused = true;
    await Promise.allSettled([...running.values()]);
  }
};
