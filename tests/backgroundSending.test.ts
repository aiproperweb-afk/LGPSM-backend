// Sending to many guests at once: it goes on after the request is answered, survives a server that stops, never sends twice, and one
// guest's (or one channel's) trouble stays theirs. A real replica set, so what is recorded together is recorded in a transaction.
import request from 'supertest';
import mongoose from 'mongoose';
import crypto from 'crypto';
import path from 'path';
import { spawn, ChildProcess } from 'child_process';
import app from '../src/app';
import { User, Role } from '../src/models/User';
import { Category } from '../src/models/Category';
import { Event } from '../src/models/Event';
import { Invitee } from '../src/models/Invitee';
import { Invitation } from '../src/models/Invitation';
import { InvitationJob } from '../src/models/InvitationJob';
import { CredentialEvent } from '../src/models/CredentialEvent';
import { Notification } from '../src/models/Notification';
import { Order } from '../src/models/Order';
import { Payment } from '../src/models/Payment';
import { Invoice } from '../src/models/Invoice';
import { invitationJobService } from '../src/services/invitationJob.service';
import { invitationCardService } from '../src/services/invitationCard.service';
import { whatsappService } from '../src/services/whatsapp.service';
import { sendEmail } from '../src/utils/email.provider';
import { generateAccessToken } from '../src/utils/token';

jest.mock('../src/utils/email.provider', () => ({ sendEmail: jest.fn(), publicApiUrl: () => undefined }));
jest.setTimeout(90_000);
const mail = sendEmail as jest.Mock;
const auth = (u: any) => ({ Authorization: `Bearer ${generateAccessToken(String(u._id), u.role)}` });
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
let mongo: ChildProcess, org: any, other: any, ev: any, n = 0;

const guests = async (count: number) => (await Invitee.insertMany(Array.from({ length: count }, () => { n += 1; return { eventId: ev._id, name: `Guest ${n}`, email: `g${n}@x.com`, mobile: `98${String(10000000 + n)}` }; }))).map((g: any) => String(g._id));
const url = () => `/api/v1/events/${ev._id}/invitations`;
const start = (ids: string[], extra: object = {}) => request(app).post(`${url()}/send`).set(auth(org)).send({ inviteeIds: ids, channel: 'EMAIL', background: true, ...extra });
const progress = async (id: string, who = org) => (await request(app).get(`${url()}/jobs/${id}`).set(auth(who))).body.job;
const finished = async (id: string) => { for (let i = 0; i < 200; i++) { const j = await progress(id); if (j?.status !== 'RUNNING') return j; await wait(100); } throw new Error('still running'); };

beforeAll(async () => {
  // the replica set lives in its own process (see tests/helpers/replSetProcess.js)
  mongo = spawn(process.execPath, [path.join(__dirname, 'helpers', 'replSetProcess.js')], { stdio: ['pipe', 'pipe', 'inherit'] });
  const uri = await new Promise<string>((resolve, reject) => {
    let said = '';
    mongo.stdout!.on('data', (d) => { said += d; const m = /URI (\S+)/.exec(said); if (m) resolve(m[1]); });
    mongo.on('exit', () => reject(new Error('replica set did not start: ' + said)));
  });
  await mongoose.connect(uri);
  await Promise.all([User, Category, Event, Invitee, Invitation, InvitationJob, CredentialEvent, Notification, Order, Payment, Invoice].map((m: any) => m.init()));
});
afterAll(async () => { await mongoose.disconnect(); mongo.removeAllListeners('exit'); mongo.kill('SIGTERM'); });
beforeEach(async () => {
  await Promise.all([User, Category, Event, Invitee, Invitation, InvitationJob, CredentialEvent, Notification, Order, Payment, Invoice].map((m: any) => m.deleteMany({})));
  org = await User.create({ fullName: 'Asha', email: 'asha@x.com', role: Role.ORGANIZER, isActive: true });
  other = await User.create({ fullName: 'Bo', email: 'bo@x.com', role: Role.ORGANIZER, isActive: true });
  const cat = await Category.create({ name: 'Corporate', isActive: true });
  ev = await Event.create({ organizerId: org._id, title: 'Summit', description: 'd', categoryId: cat._id, format: 'PHYSICAL', status: 'PUBLISHED', contactNumber: '9007000891', location: { address: 'Kolkata' }, schedule: { start: new Date(Date.now() + 864e5), end: new Date(Date.now() + 900e5) } });
  jest.spyOn(invitationCardService, 'generateInvitationCardPNG').mockResolvedValue(Buffer.from('card'));
  mail.mockReset().mockResolvedValue(true);
});
afterEach(() => jest.restoreAllMocks());

it('answers at once, sends to everybody once, and reports each guest at the end', async () => {
  const ids = await guests(40);
  mail.mockImplementation(async () => { await wait(60); return true; });
  const res = await start(ids);
  expect(res.status).toBe(202);
  expect(res.body.job).toMatchObject({ total: 40 });
  const current = (await request(app).get(`${url()}/jobs/current`).set(auth(org))).body.job;
  expect(current).toMatchObject({ id: res.body.job.id, status: 'RUNNING', total: 40 });
  const job = await finished(res.body.job.id);
  expect(job).toMatchObject({ status: 'DONE', total: 40, done: 40, summary: { sent: 40, failed: 0, skipped: 0 } });
  expect(job.results).toHaveLength(40);
  expect(mail).toHaveBeenCalledTimes(40);
  // every pass the door will be shown is the one that was sent, and its history is complete
  const sent: any[] = await Invitation.find({ eventId: ev._id }).lean();
  const held = new Map((await Invitee.find({ eventId: ev._id }).lean()).map((g: any) => [String(g._id), g]));
  expect(sent.every((i) => i.status === 'SENT' && held.get(String(i.inviteeId))!.qrTokenHash === i.tokenHash && !held.get(String(i.inviteeId))!.sendClaimAt)).toBe(true);
  expect(await CredentialEvent.countDocuments({ eventId: ev._id })).toBe(80);
  expect(await Notification.countDocuments({ userId: org._id, title: 'Invitations sent' })).toBe(1);
  expect((await request(app).get(`${url()}/jobs/current`).set(auth(org))).body.job).toBeNull();
});

it('refuses exactly what a send that is waited for refuses, before anything is stored', async () => {
  const ids = await guests(1);
  await Event.updateOne({ _id: ev._id }, { status: 'CANCELLED' });
  expect((await start(ids)).status).toBe(409);
  await Event.updateOne({ _id: ev._id }, { status: 'PUBLISHED', invitationType: 'PRINT' });
  expect((await start(ids)).body.code).toBe('PRINT_ONLY_EVENT');
  // WhatsApp at a price, not paid for
  process.env.WHATSAPP_ACCESS_TOKEN = 't';
  const billed: any = await Event.create({ ...ev.toObject(), _id: new mongoose.Types.ObjectId(), title: 'Billed', status: 'PUBLISHED', invitationType: 'DIGITAL', pricing: { ratePerInvitee: 3, currency: 'INR', lockedAt: new Date(), model: 'SINGLE' } });
  const [g] = await Invitee.create([{ eventId: billed._id, name: 'P', email: 'p@x.com', mobile: '9811111111' }]);
  const unpaid = await request(app).post(`/api/v1/events/${billed._id}/invitations/send`).set(auth(org)).send({ inviteeIds: [String(g._id)], channel: 'WHATSAPP', background: true });
  delete process.env.WHATSAPP_ACCESS_TOKEN;
  expect([unpaid.status, unpaid.body.code]).toEqual([402, 'PAYMENT_REQUIRED']);
  expect(await InvitationJob.countDocuments()).toBe(0);
  expect(mail).not.toHaveBeenCalled();
});

it('somebody else cannot follow a send', async () => {
  const { body } = await start(await guests(1));
  expect(await progress(body.job.id, other)).toBeUndefined();
  await finished(body.job.id);
});

it('pressed twice at once: every guest still gets one message', async () => {
  const ids = await guests(15);
  mail.mockImplementation(async () => { await wait(30); return true; });
  const [a, b] = await Promise.all([start(ids), start(ids)]);
  await Promise.all([a, b].map((r) => finished(r.body.job.id)));
  expect(mail).toHaveBeenCalledTimes(15);
});

it('one guest whose message fails does not stop the others, and can be sent to again', async () => {
  const ids = await guests(10);
  mail.mockImplementation(async (to: string) => { if (to === `g${n}@x.com`) throw new Error('FAILED_TO_SEND_EMAIL'); return true; });
  const job = await finished((await start(ids)).body.job.id);
  expect(job.summary).toEqual({ sent: 9, failed: 1, skipped: 0 });
  mail.mockResolvedValue(true);
  const failed = await Invitation.findOne({ eventId: ev._id, status: 'FAILED' });
  const again = await request(app).post(`${url()}/resend`).set(auth(org)).send({ invitationIds: [String(failed!._id)], channel: 'EMAIL', background: true });
  expect(again.status).toBe(202);
  expect((await finished(again.body.job.id)).summary.sent).toBe(1);
});

it('both channels go at the same time, and one being down does not stop the other', async () => {
  const ids = await guests(2);
  process.env.WHATSAPP_ACCESS_TOKEN = 't';
  let mailBusy = false, together = false;
  mail.mockImplementation(async () => { mailBusy = true; await wait(80); mailBusy = false; return true; });
  jest.spyOn(whatsappService, 'sendInvitationWhatsApp').mockImplementation(async () => { await wait(20); together ||= mailBusy; throw new Error('WHATSAPP_TEMPLATE_SEND_FAILED: down'); });
  const job = await finished((await start(ids, { channel: 'BOTH' })).body.job.id);
  delete process.env.WHATSAPP_ACCESS_TOKEN;
  expect(together).toBe(true);
  expect(job.results.every((r: any) => r.status === 'SENT' && r.emailStatus === 'SENT' && r.whatsappStatus === 'FAILED')).toBe(true);
});

it('a server that died: another carries on with the guests who are left, and nobody is sent to twice', async () => {
  const ids = await guests(12);
  // five were delivered: four written down on the job, the fifth only as an invitation
  await request(app).post(`${url()}/send`).set(auth(org)).send({ inviteeIds: ids.slice(0, 5), channel: 'EMAIL' });
  mail.mockClear();
  const made = new Date(Date.now() - 120_000);
  const job: any = await InvitationJob.create({ eventId: ev._id, userId: org._id, userRole: 'ORGANIZER', kind: 'SEND', channel: 'EMAIL', ids, owner: 'gone', results: ids.slice(0, 4).map((id) => ({ inviteeId: id, status: 'SENT' })) });
  await InvitationJob.collection.updateOne({ _id: job._id }, { $set: { createdAt: made, aliveAt: made } });
  await Promise.all([invitationJobService.resumeAll(), invitationJobService.resumeAll()]);
  const after = await finished(String(job._id));
  expect(after).toMatchObject({ status: 'DONE', done: 12, summary: { sent: 12, failed: 0, skipped: 0 } });
  expect(mail).toHaveBeenCalledTimes(7);
  expect((await Notification.findOne({ userId: org._id, title: 'Invitations sent' }).sort({ createdAt: -1 }))!.message).toContain('12 invitations');
});

it('a send that is alive is left alone', async () => {
  const job: any = await InvitationJob.create({ eventId: ev._id, userId: org._id, userRole: 'ORGANIZER', kind: 'SEND', channel: 'EMAIL', ids: await guests(1), owner: 'another server' });
  await invitationJobService.resumeAll();
  expect((await InvitationJob.findById(job._id))!.owner).toBe('another server');
  expect(mail).not.toHaveBeenCalled();
});

it('what a delivery comes to is kept together or not at all, and asked for again when the database was away for a moment', async () => {
  const [id] = await guests(1);
  const create = jest.spyOn(CredentialEvent, 'create').mockRejectedValueOnce(new Error('connection lost'));
  const res = await request(app).post(`${url()}/send`).set(auth(org)).send({ inviteeIds: [id], channel: 'EMAIL' });
  expect(res.body.summary.sent).toBe(1);
  expect(create).toHaveBeenCalledTimes(2);
  expect(mail).toHaveBeenCalledTimes(1);
  expect(await Invitation.countDocuments({ inviteeId: id })).toBe(1);
  expect(await CredentialEvent.countDocuments({ inviteeId: id })).toBe(2);
  expect((await Invitee.findById(id))!.credentialVersion).toBe(1);
});

it('a payment is settled whole: when its invoice cannot be written it is not marked paid, and the next notice settles it once', async () => {
  process.env.RAZORPAY_WEBHOOK_SECRET = 'whsec';
  const order: any = await Order.create({ kind: 'EVENT_BILL', userId: org._id, eventId: ev._id, quantity: 1, invitees: 3, amount: 9, currency: 'INR', providerOrderId: 'order_1', status: 'PENDING' });
  await Payment.create({ orderId: order._id, userId: org._id, eventId: ev._id, provider: 'RAZORPAY', providerOrderId: 'order_1', amountBase: 9, taxAmount: 0, totalAmount: 9, currency: 'INR', status: 'CREATED', signatureVerified: false });
  const body = JSON.stringify({ event: 'payment.captured', payload: { payment: { entity: { id: 'pay_1', order_id: 'order_1' } } } });
  const { paymentService } = await import('../src/services/payment.service');
  const notice = () => paymentService.handleWebhook(Buffer.from(body), crypto.createHmac('sha256', 'whsec').update(body).digest('hex'));
  jest.spyOn(Invoice, 'create').mockRejectedValueOnce(new Error('connection lost') as never);
  await expect(notice()).rejects.toThrow('connection lost');
  expect((await Payment.findOne({ providerOrderId: 'order_1' }))!.status).toBe('CREATED');
  expect((await Order.findById(order._id))!.status).toBe('PENDING');
  await Promise.all([notice(), notice(), notice()]);
  expect((await Payment.findOne({ providerOrderId: 'order_1' }))!.status).toBe('PAID');
  expect((await Order.findById(order._id))!.status).toBe('PAID');
  expect(await Invoice.countDocuments()).toBe(1);
  delete process.env.RAZORPAY_WEBHOOK_SECRET;
});
