"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.invitationJobService = void 0;
const crypto_1 = __importDefault(require("crypto"));
const mongoose_1 = __importDefault(require("mongoose"));
const Invitation_1 = require("../models/Invitation");
const InvitationJob_1 = require("../models/InvitationJob");
const invitation_service_1 = require("./invitation.service");
const SAVE_EVERY_MS = 1_000;
const QUIET_MS = 45_000; // no sign of life for this long: the server doing it is gone
const MOST_STARTS = 20;
const me = crypto_1.default.randomUUID();
const running = new Map();
let paused = false;
const compact = (r) => ({
    inviteeId: r.inviteeId, invitationId: r.invitationId, status: r.status === 'SENT' || r.status === 'FAILED' ? r.status : 'SKIPPED',
    failureReason: r.failureReason, emailStatus: r.emailStatus, whatsappStatus: r.whatsappStatus
});
/** Writes outcomes down about once a second, all that came in together, and shows the server is still at it */
function recorder(jobId) {
    let waiting = [];
    let saved = Date.now();
    let writing = Promise.resolve();
    const save = () => (writing = writing.then(async () => {
        const batch = waiting;
        if (!batch.length && Date.now() - saved < QUIET_MS / 4)
            return;
        waiting = [];
        try {
            await InvitationJob_1.InvitationJob.updateOne({ _id: jobId, owner: me }, { $set: { aliveAt: new Date() }, ...(batch.length ? { $push: { results: { $each: batch } } } : {}) });
            saved = Date.now();
        }
        catch (e) {
            waiting = [...batch, ...waiting]; // the database was away for a moment: kept for the next round
            console.error('Send progress not saved:', e?.message);
        }
    }));
    const timer = setInterval(() => void save(), SAVE_EVERY_MS);
    timer.unref();
    return { add: (r) => { waiting.push(compact(r)); }, stop: async () => { clearInterval(timer); await save(); if (waiting.length)
            await save(); } };
}
const run = (r, options) => r.kind === 'SEND'
    ? invitation_service_1.invitationService.sendInvitations(r.eventId, r.user, r.ids, r.channel || Invitation_1.DeliveryChannel.EMAIL, { ...options, payLater: r.payLater })
    : invitation_service_1.invitationService.resendInvitations(r.eventId, r.user, r.ids, r.channel, { ...options, payLater: r.payLater });
async function finish(jobId, work, record) {
    let failure;
    try {
        await work;
    }
    catch (e) {
        failure = e;
    }
    await record.stop();
    if (failure?.message === invitation_service_1.SEND_PAUSED) {
        // this server is shutting down: whoever looks next carries on at once
        await InvitationJob_1.InvitationJob.updateOne({ _id: jobId, owner: me }, { $set: { aliveAt: new Date(0) } });
        return;
    }
    if (failure)
        console.error('Sending stopped:', failure?.message);
    const ENDED = { EVENT_CANCELLED: 'The event was cancelled, so the remaining invitations were not sent.', EVENT_ENDED: 'The event is over, so the remaining invitations were not sent.' };
    await InvitationJob_1.InvitationJob.updateOne({ _id: jobId, owner: me }, { $set: { status: failure ? 'FAILED' : 'DONE', finishedAt: new Date(), ...(failure ? { message: ENDED[failure?.message] || 'Some invitations could not be sent. Please send them again.' } : {}) } });
}
const track = (jobId, work) => {
    const key = String(jobId);
    running.set(key, work.catch((e) => console.error('Send job failed:', e?.message)).finally(() => { running.delete(key); }));
};
exports.invitationJobService = {
    /**
     * Starts sending and answers as soon as it is certain that it may go ahead: the same checks as a send that is waited for (the event, the
     * guests, the payment) are made first, and their refusals are thrown to the caller. Nothing is sent before the job is stored.
     */
    start(request) {
        return new Promise((resolve, reject) => {
            const jobId = new mongoose_1.default.Types.ObjectId();
            const record = recorder(jobId);
            let started = false;
            const work = run(request, {
                paused: () => paused,
                onOutcome: record.add,
                onReady: async (total) => {
                    await InvitationJob_1.InvitationJob.create({ _id: jobId, eventId: request.eventId, userId: request.user.userId, userRole: request.user.role, kind: request.kind, channel: request.channel, ids: request.ids, owner: me });
                    started = true;
                    track(jobId, finish(jobId, work, record));
                    resolve({ id: String(jobId), total });
                }
            });
            work.catch((e) => { if (!started) {
                void record.stop();
                reject(e);
            } });
        });
    },
    /** How a send is going; its per-guest outcomes are included once it has finished */
    async progress(eventId, user, jobId) {
        const mine = { eventId, ...(user.role === 'ADMIN' ? {} : { userId: new mongoose_1.default.Types.ObjectId(user.userId) }) };
        if (jobId && !mongoose_1.default.Types.ObjectId.isValid(jobId))
            return null;
        const [job] = await InvitationJob_1.InvitationJob.aggregate([
            { $match: { ...mine, eventId: new mongoose_1.default.Types.ObjectId(eventId), ...(jobId ? { _id: new mongoose_1.default.Types.ObjectId(jobId) } : { status: 'RUNNING' }) } },
            { $sort: { createdAt: -1 } }, { $limit: 1 },
            { $project: {
                    kind: 1, channel: 1, status: 1, message: 1, createdAt: 1, finishedAt: 1, total: { $size: '$ids' }, done: { $size: '$results' },
                    ...Object.fromEntries([['sent', 'SENT'], ['failed', 'FAILED'], ['skipped', 'SKIPPED']].map(([k, s]) => [k, { $size: { $filter: { input: '$results', cond: { $eq: ['$$this.status', s] } } } }])),
                    results: { $cond: [{ $eq: ['$status', 'RUNNING'] }, '$$REMOVE', '$results'] }
                } }
        ]);
        if (!job)
            return null;
        const { _id, sent, failed, skipped, ...rest } = job;
        return { id: String(_id), ...rest, summary: { sent, failed, skipped } };
    },
    /** Carries on with sends whose server stopped. Taking one over is a single step in the database, so only one server ever does. */
    async resumeAll() {
        while (!paused) {
            const job = await InvitationJob_1.InvitationJob.findOneAndUpdate({ status: 'RUNNING', aliveAt: { $lt: new Date(Date.now() - QUIET_MS) }, _id: { $nin: [...running.keys()] } }, { $set: { owner: me, aliveAt: new Date() }, $inc: { starts: 1 } }, { returnDocument: 'after' }).lean();
            if (!job)
                return;
            track(job._id, this.resume(job));
        }
    },
    async resume(job) {
        const record = recorder(job._id);
        const idOf = (r) => String(job.kind === 'SEND' ? r.inviteeId : r.invitationId);
        const done = new Set(job.results.map(idOf));
        let left = job.ids.map(String).filter((id) => !done.has(id));
        const before = [...job.results];
        if (job.kind === 'SEND' && left.length) {
            // delivered in the server's last second, before it could be written down here
            const delivered = await Invitation_1.Invitation.find({ eventId: job.eventId, inviteeId: { $in: left }, status: Invitation_1.InvitationDeliveryStatus.SENT, sentAt: { $gte: job.createdAt } }).select('inviteeId status emailStatus whatsappStatus').lean();
            for (const d of delivered) {
                const r = { inviteeId: d.inviteeId, status: 'SENT', emailStatus: d.emailStatus, whatsappStatus: d.whatsappStatus };
                before.push(r);
                record.add(r);
                done.add(String(d.inviteeId));
            }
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
