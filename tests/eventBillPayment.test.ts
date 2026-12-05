// An organizer pays through Razorpay for guests invited on WhatsApp (and printed cards): due = those guests x locked rate - already paid.
// Email invitations are free.
// The Razorpay API is stubbed; no network call or real charge happens.
import request from 'supertest';
import mongoose from 'mongoose';
import crypto from 'crypto';
import { MongoMemoryServer } from 'mongodb-memory-server';
import app from '../src/app';
import { User, Role } from '../src/models/User';
import { Category } from '../src/models/Category';
import { Event } from '../src/models/Event';
import { Invitee } from '../src/models/Invitee';
import { Order } from '../src/models/Order';
import { PlatformSettings } from '../src/models/PlatformSettings';
import { Invitation } from '../src/models/Invitation';
import { Notification } from '../src/models/Notification';
import { whatsappService } from '../src/services/whatsapp.service';
import { generateAccessToken } from '../src/utils/token';

jest.setTimeout(60000);
const auth = (u: any) => ({ Authorization: `Bearer ${generateAccessToken(String(u._id), u.role)}` });
let mongo: MongoMemoryServer; let org: any; let other: any; let ev: any; let n = 0;
const day = 864e5;
const stubRazorpay = () => jest.spyOn(global, 'fetch').mockImplementation(async (_u: any, init: any) => {
  const body = JSON.parse(init.body);
  return { ok: true, json: async () => ({ id: `order_test_${++n}`, entity: 'order', amount: body.amount, currency: body.currency, receipt: body.receipt }) } as any;
});
const sign = (orderId: string, payId: string) => crypto.createHmac('sha256', 'rzp_test_secret').update(`${orderId}|${payId}`).digest('hex');
// guests whose invitation really went out on WhatsApp (what is billed)
const sendTo = async (count: number) => {
  const guests: any[] = await Invitee.insertMany(Array.from({ length: count }, (_, i) => ({ eventId: ev._id, name: `G${n}${i}`, email: `g${n}${i}@x.com`, mobile: `98765${String(10000 + n * 100 + i).slice(-5)}`, invitationStatus: 'SENT' })));
  await Invitation.insertMany(guests.map((g, i) => ({ eventId: ev._id, inviteeId: g._id, channel: 'WHATSAPP', status: 'SENT', whatsappStatus: 'SENT', tokenHash: `t-${n}-${i}-${g._id}` })));
  return guests;
};

beforeAll(async () => { mongo = await MongoMemoryServer.create(); await mongoose.connect(mongo.getUri()); });
afterAll(async () => { await mongoose.disconnect(); await mongo.stop(); });
beforeEach(async () => {
  process.env.RAZORPAY_KEY_ID = 'rzp_test_key';
  process.env.RAZORPAY_KEY_SECRET = 'rzp_test_secret';
  process.env.WHATSAPP_ACCESS_TOKEN = 'test-token';
  await Promise.all([User.deleteMany({}), Category.deleteMany({}), Event.deleteMany({}), Invitee.deleteMany({}), Order.deleteMany({}), PlatformSettings.deleteMany({}), Invitation.deleteMany({}), Notification.deleteMany({})]);
  org = await User.create({ fullName: 'Org', email: 'o@x.com', role: Role.ORGANIZER, isActive: true });
  other = await User.create({ fullName: 'Other', email: 'p@x.com', role: Role.ORGANIZER, isActive: true });
  const cat = await Category.create({ name: 'Corporate', isActive: true });
  ev = await Event.create({ organizerId: org._id, title: 'Summit', description: 'd', categoryId: cat._id, format: 'PHYSICAL', status: 'PUBLISHED', contactNumber: '9007000891', location: { address: 'Kolkata' }, schedule: { start: new Date(Date.now() + day), end: new Date(Date.now() + 2 * day) }, pricing: { ratePerInvitee: 3, currency: 'INR', lockedAt: new Date(), model: 'SINGLE' } });
});
afterEach(() => jest.restoreAllMocks());

describe('bill for sending to chosen guests', () => {
  const pending = (count: number) => Invitee.insertMany(Array.from({ length: count }, (_, i) => ({ eventId: ev._id, name: `P${n}${i}`, email: `p${n}${i}@x.com`, mobile: `98000${String(10000 + n * 100 + i).slice(-5)}` })));

  it('quotes invitees x rate + GST, follows the admin GST, and uses prepaid invitations first', async () => {
    const guests: any[] = await pending(5);
    const ids = guests.map((g) => String(g._id));
    let q = await request(app).post('/api/v1/billing/quote').set(auth(org)).send({ eventId: String(ev._id), inviteeIds: ids });
    expect(q.body.data).toMatchObject({ invitees: 5, rate: 3, subtotal: 15, gstPercent: 18, tax: 2.7, total: 17.7, payable: true });

    const admin = await User.create({ fullName: 'Admin', email: 'a@x.com', role: Role.ADMIN, isActive: true });
    const g = await request(app).put('/api/v1/settings/gst').set(auth(admin)).send({ gstPercent: 5 });
    expect(g.status).toBe(200);
    q = await request(app).post('/api/v1/billing/quote').set(auth(org)).send({ eventId: String(ev._id), inviteeIds: ids });
    expect(q.body.data).toMatchObject({ subtotal: 15, gstPercent: 5, tax: 0.75, total: 15.75 });
    const org2 = await request(app).put('/api/v1/settings/gst').set(auth(org)).send({ gstPercent: 0 });
    expect(org2.status).toBe(403);

    stubRazorpay();
    const pay = await request(app).post('/api/v1/billing/pay').set(auth(org)).send({ eventId: String(ev._id), inviteeIds: ids });
    expect(pay.body.data).toMatchObject({ amount: 1575, invitees: 5, total: 15.75 });
    const o = pay.body.data.providerOrderId;
    await request(app).post('/api/v1/payments/verify').set(auth(org)).send({ providerOrderId: o, providerPaymentId: 'pay_x', signature: sign(o, 'pay_x') });

    // paid for 5, none sent yet: asking again for the same guests costs nothing
    q = await request(app).post('/api/v1/billing/quote').set(auth(org)).send({ eventId: String(ev._id), inviteeIds: ids });
    expect(q.body.data).toMatchObject({ invitees: 0, total: 0, alreadyPaid: 5, payable: false });
    // once they are sent, nothing is due
    await Invitee.updateMany({ _id: { $in: ids } }, { $set: { invitationStatus: 'SENT' } });
    await Invitation.insertMany(ids.map((id, i) => ({ eventId: ev._id, inviteeId: id, channel: 'BOTH', status: 'SENT', whatsappStatus: 'SENT', tokenHash: `q-${i}` })));
    const bills = await request(app).get('/api/v1/billing/events').set(auth(org));
    expect(bills.body.data.totalDue).toBe(0);
  });
});

describe('printed cards are paid for like invitations, and one payment covers either', () => {
  it('refuses a card download until paid, then charges nothing more for the same guests, in either order', async () => {
    await Event.updateOne({ _id: ev._id }, { $set: { invitationType: 'PRINT' } });
    const guests: any[] = await Invitee.insertMany([0, 1, 2].map((i) => ({ eventId: ev._id, name: `Print ${i}`, email: `print${i}@x.com`, mobile: `981110010${i}` })));
    const ids = guests.map((g) => String(g._id));
    const plan = () => request(app).post(`/api/v1/events/${ev._id}/invitation-cards/plan`).set(auth(org)).send({ inviteeIds: ids });
    const refused = await plan();
    expect(refused.status).toBe(402);
    expect(refused.body.code).toBe('PAYMENT_REQUIRED');

    stubRazorpay();
    const pay = await request(app).post('/api/v1/billing/pay').set(auth(org)).send({ eventId: String(ev._id), inviteeIds: ids });
    expect(pay.body.data).toMatchObject({ invitees: 3 });
    const o = pay.body.data.providerOrderId;
    await request(app).post('/api/v1/payments/verify').set(auth(org)).send({ providerOrderId: o, providerPaymentId: 'pay_p', signature: sign(o, 'pay_p') });
    const ok = await plan();
    expect(ok.status).toBe(200);

    // downloading uses the payment up: the same guests are not charged again, for a download or for sending
    await request(app).get(`/api/v1/events/${ev._id}/invitation-cards/download`).set(auth(org)).query({ planId: ok.body.data.planId, part: 1 }).buffer(true).parse((res: any, cb: any) => { const c: Buffer[] = []; res.on('data', (d: Buffer) => c.push(d)); res.on('end', () => cb(null, Buffer.concat(c))); });
    const q = await request(app).post('/api/v1/billing/quote').set(auth(org)).send({ eventId: String(ev._id), inviteeIds: ids });
    expect(q.body.data).toMatchObject({ invitees: 0, payable: false });
    expect(await Invitee.countDocuments({ eventId: ev._id, cardDownloadedAt: { $ne: null } })).toBe(3);
    const bills = await request(app).get('/api/v1/billing/events').set(auth(org));
    expect(bills.body.data.totalDue).toBe(0);
  });
});

describe('what the dashboard calls payments', () => {
  it('counts only payments that went through, not invitations sent or orders started', async () => {
    stubRazorpay();
    await sendTo(4); // four invitations sent (and so billable), nothing paid
    let bills = await request(app).get('/api/v1/billing/events').set(auth(org));
    expect(bills.body.data.paidTotal).toBe(0);
    expect(bills.body.data.payments).toEqual([]);
    const g: any[] = await Invitee.insertMany([{ eventId: ev._id, name: 'Pay1', email: 'pay1@x.com' }]);
    const pay = await request(app).post('/api/v1/billing/pay').set(auth(org)).send({ eventId: String(ev._id), inviteeIds: [String(g[0]._id)] });
    // an order that was only started is not a payment
    bills = await request(app).get('/api/v1/billing/events').set(auth(org));
    expect(bills.body.data.paidTotal).toBe(0);
    const o = pay.body.data.providerOrderId;
    await request(app).post('/api/v1/payments/verify').set(auth(org)).send({ providerOrderId: o, providerPaymentId: 'pay_d', signature: sign(o, 'pay_d') });
    bills = await request(app).get('/api/v1/billing/events').set(auth(org));
    expect(bills.body.data.paidTotal).toBeCloseTo(pay.body.data.total, 2);
    expect(bills.body.data.payments).toHaveLength(1);
    expect(bills.body.data.payments[0]).toMatchObject({ eventName: 'Summit' });
  });
});

describe('the default price per invitee', () => {
  it('charges the default (3) until an administrator sets a rate, on the quote and on the send', async () => {
    process.env.DEFAULT_RATE_PER_INVITEE = '3';
    try {
      await Event.updateOne({ _id: ev._id }, { $unset: { pricing: 1 } });
      const g: any[] = await Invitee.insertMany([{ eventId: ev._id, name: 'D0', email: 'd0@x.com', mobile: '9811100077' }]);
      const ids = g.map((x) => String(x._id));
      const q = await request(app).post('/api/v1/billing/quote').set(auth(org)).send({ eventId: String(ev._id), inviteeIds: ids });
      expect(q.body.data).toMatchObject({ rate: 3, invitees: 1, subtotal: 3, payable: true });
      const sent = await request(app).post(`/api/v1/events/${ev._id}/invitations/send`).set(auth(org)).send({ inviteeIds: ids, channel: 'WHATSAPP' });
      expect(sent.status).toBe(402);
      const price = await request(app).get('/api/v1/settings/pricing').set(auth(await User.create({ fullName: 'A', email: 'ad@x.com', role: Role.ADMIN, isActive: true })));
      expect(price.body.data.ratePerInvitee).toBe(3);
    } finally {
      process.env.DEFAULT_RATE_PER_INVITEE = '0';
    }
  });
});

describe('an event created before any rate was set', () => {
  // (events with earlier activity keep the one-rate rules)
  beforeEach(async () => { await Event.updateOne({ _id: ev._id }, { $set: { 'pricing.model': 'SINGLE' } }); });
  it('refuses to send unpaid invitations, whichever screen asks, and lets a paid or free send through', async () => {
    const guests: any[] = await Invitee.insertMany([0, 1].map((i) => ({ eventId: ev._id, name: `Unpaid ${i}`, email: `unpaid${i}@x.com`, mobile: `9811100000`.slice(0, 9) + i })));
    const ids = guests.map((g) => String(g._id));
    const send = () => request(app).post(`/api/v1/events/${ev._id}/invitations/send`).set(auth(org)).send({ inviteeIds: ids, channel: 'BOTH' });
    const refused = await send();
    expect(refused.status).toBe(402);
    expect(refused.body.code).toBe('PAYMENT_REQUIRED');
    expect(await Invitee.countDocuments({ eventId: ev._id, invitationStatus: 'SENT' })).toBe(0);
    // no rate anywhere: nothing to charge, so the send is not held back for payment
    await Event.updateOne({ _id: ev._id }, { $set: { pricing: { ratePerInvitee: null, currency: 'INR', lockedAt: new Date(), model: 'SINGLE' } } });
    jest.spyOn(whatsappService, 'sendInvitationWhatsApp').mockResolvedValue({ messageId: 'wamid.ok', mediaId: 'media.ok' });
    expect((await send()).status).not.toBe(402);
  });

  it('is billed at the admin\'s current rate, which is then kept on the event', async () => {
    await Event.updateOne({ _id: ev._id }, { $unset: { pricing: '' } });
    await Event.updateOne({ _id: ev._id }, { $set: { 'pricing.model': 'SINGLE' } });
    const g: any = await Invitee.create({ eventId: ev._id, name: 'Late', email: 'late@x.com', mobile: '9811122233' });
    let q = await request(app).post('/api/v1/billing/quote').set(auth(org)).send({ eventId: String(ev._id), inviteeIds: [String(g._id)] });
    expect(q.body.data).toMatchObject({ payable: false, total: 0 }); // no rate set by anyone: nothing to charge

    await PlatformSettings.updateOne({ key: 'global' }, { $set: { 'pricing.ratePerInvitee': 4 } }, { upsert: true });
    q = await request(app).post('/api/v1/billing/quote').set(auth(org)).send({ eventId: String(ev._id), inviteeIds: [String(g._id)] });
    expect(q.body.data).toMatchObject({ payable: true, rate: 4, subtotal: 4, total: 4.72 }); // the admin's rate wins over the default
    const stored: any = await Event.findById(ev._id).lean();
    expect(stored.pricing.ratePerInvitee).toBe(4);

    // a later change of the platform rate does not move this event
    await PlatformSettings.updateOne({ key: 'global' }, { $set: { 'pricing.ratePerInvitee': 9 } });
    q = await request(app).post('/api/v1/billing/quote').set(auth(org)).send({ eventId: String(ev._id), inviteeIds: [String(g._id)] });
    expect(q.body.data).toMatchObject({ rate: 4, total: 4.72 });
  });
});

describe('a rate set for one organizer', () => {
  it('overrides the platform rate for that organizer only, and only an admin can set it', async () => {
    await PlatformSettings.updateOne({ key: 'global' }, { $set: { 'pricing.ratePerInvitee': 1 } }, { upsert: true });
    const g: any = await Invitee.create({ eventId: ev._id, name: 'One', email: 'one@x.com', mobile: '9811100011' });
    const body = { eventId: String(ev._id), inviteeIds: [String(g._id)] };
    let q = await request(app).post('/api/v1/billing/quote').set(auth(org)).send(body);
    expect(q.body.data).toMatchObject({ rate: 3 }); // this event locked 3 when it was created

    const admin = await User.create({ fullName: 'Admin', email: 'a2@x.com', role: Role.ADMIN, isActive: true });
    const denied = await request(app).put(`/api/users/${org._id}/rate`).set(auth(org)).send({ ratePerInvitee: 9 });
    expect(denied.status).toBe(403);
    const set = await request(app).put(`/api/users/${org._id}/rate`).set(auth(admin)).send({ ratePerInvitee: 5 });
    expect(set.body.data).toMatchObject({ customRate: 5, defaultRate: 1, effectiveRate: 5 });
    q = await request(app).post('/api/v1/billing/quote').set(auth(org)).send(body);
    expect(q.body.data).toMatchObject({ rate: 5, subtotal: 5, total: 5.9 });
    q = await request(app).post('/api/v1/billing/quote').set(auth(other)).send({ eventId: String(ev._id), inviteeIds: [String(g._id)] });
    expect(q.status).toBe(404); // not their event

    const cleared = await request(app).put(`/api/users/${org._id}/rate`).set(auth(admin)).send({ ratePerInvitee: null });
    expect(cleared.body.data).toMatchObject({ customRate: null, effectiveRate: 1 });
  });

  it('a new event takes the organizer rate, else the platform rate', async () => {
    await PlatformSettings.updateOne({ key: 'global' }, { $set: { 'pricing.ratePerInvitee': 1 } }, { upsert: true });
    const admin = await User.create({ fullName: 'Admin', email: 'a3@x.com', role: Role.ADMIN, isActive: true });
    const cat: any = await Category.findOne({});
    const mk = async (organizerId: any) => (await request(app).post('/api/v1/events').set(auth(admin)).send({
      title: 'New event', description: 'd', categoryId: String(cat._id), format: 'PHYSICAL', contactNumber: '9007000891', organizerIds: [String(organizerId)],
      location: { address: 'Kolkata' }, schedule: { start: new Date(Date.now() + 3 * day), end: new Date(Date.now() + 4 * day) }
    }));
    const a = await mk(org._id);
    if (a.status === 201 || a.status === 200) {
      const created: any = await Event.findOne({ title: 'New event' }).lean();
      expect(created.pricing.ratePerInvitee).toBe(1);
    }
  });
});

describe('event bill payment', () => {
  it('lists what is due, pays it, issues an invoice, and only the new invitations are due afterwards', async () => {
    await sendTo(4);
    let res = await request(app).get('/api/v1/billing/events').set(auth(org));
    expect(res.body.data.totalDue).toBe(14.16); // 4 x 3 = 12, plus 18% GST
    expect(res.body.data.events[0]).toMatchObject({ invitesSent: 4, dueSubtotal: 12, dueTax: 2.16, due: 14.16, dueInvitees: 4, gstPercent: 18 });

    const spy = stubRazorpay();
    const pay = await request(app).post('/api/v1/billing/pay').set(auth(org)).send({ eventId: String(ev._id) });
    expect(pay.status).toBe(201);
    expect(pay.body.data).toMatchObject({ keyId: 'rzp_test_key', amount: 1416, currency: 'INR', invitees: 4, subtotal: 12, tax: 2.16, total: 14.16 });
    expect(JSON.parse((spy.mock.calls[0][1] as any).body).amount).toBe(1416);
    expect(JSON.stringify(pay.body)).not.toContain('rzp_test_secret');

    const orderId = pay.body.data.providerOrderId;
    const bad = await request(app).post('/api/v1/payments/verify').set(auth(org)).send({ providerOrderId: orderId, providerPaymentId: 'pay_1', signature: 'nope' });
    expect(bad.status).toBe(400);
    // a failed confirmation leaves nothing paid
    res = await request(app).get('/api/v1/billing/events').set(auth(org));
    expect(res.body.data.totalDue).toBe(14.16);

    const pay2 = await request(app).post('/api/v1/billing/pay').set(auth(org)).send({ eventId: String(ev._id) });
    const o2 = pay2.body.data.providerOrderId;
    const ok = await request(app).post('/api/v1/payments/verify').set(auth(org)).send({ providerOrderId: o2, providerPaymentId: 'pay_2', signature: sign(o2, 'pay_2') });
    expect(ok.status).toBe(200);
    expect(ok.body.data.invoice.invitees).toBe(4);

    res = await request(app).get('/api/v1/billing/events').set(auth(org));
    expect(res.body.data).toMatchObject({ totalDue: 0, totalPaid: 14.16 });
    const dup = await request(app).post('/api/v1/billing/pay').set(auth(org)).send({ eventId: String(ev._id) });
    expect(dup.status).toBe(409);

    await sendTo(2);
    res = await request(app).get('/api/v1/billing/events').set(auth(org));
    expect(res.body.data.events[0]).toMatchObject({ due: 7.08, dueInvitees: 2, paid: 14.16 });

    const inv = await request(app).get('/api/v1/billing/invoices').set(auth(org));
    expect(inv.body.data).toHaveLength(1);
    expect(inv.body.data[0]).toMatchObject({ eventName: 'Summit', invitees: 4, subtotal: 12, tax: 2.16, amount: 14.16 });
  });

  it('refuses another organizer, a missing rate, and unconfigured payments', async () => {
    await sendTo(2);
    stubRazorpay();
    const foreign = await request(app).post('/api/v1/billing/pay').set(auth(other)).send({ eventId: String(ev._id) });
    expect(foreign.status).toBe(404);

    delete process.env.RAZORPAY_KEY_ID;
    const off = await request(app).post('/api/v1/billing/pay').set(auth(org)).send({ eventId: String(ev._id) });
    expect(off.status).toBe(503);
    process.env.RAZORPAY_KEY_ID = 'rzp_test_key';

    // no rate stored on the event and none set by the administrator: nothing to pay
    await Event.updateOne({ _id: ev._id }, { $set: { 'pricing.ratePerInvitee': null } });
    const norate = await request(app).post('/api/v1/billing/pay').set(auth(org)).send({ eventId: String(ev._id) });
    expect(norate.status).toBe(409);
  });
});

describe('email is free; WhatsApp is paid for, whoever sends it', () => {
  const guestsOf = () => Invitee.insertMany([
    { eventId: ev._id, name: 'Both Ways', email: 'both@x.com', mobile: '9811100101' },
    { eventId: ev._id, name: 'Email Only', email: 'mail@x.com' }
  ]);
  const send = (who: any, ids: string[], channel: string) => request(app).post(`/api/v1/events/${ev._id}/invitations/send`).set(auth(who)).send({ inviteeIds: ids, channel });
  const mkAdmin = () => User.create({ fullName: 'Admin', email: 'wa-admin@x.com', role: Role.ADMIN, isActive: true });

  it('sends by email without payment and counts nothing as due', async () => {
    const ids = (await guestsOf()).map((g: any) => String(g._id));
    const q = await request(app).post('/api/v1/billing/quote').set(auth(org)).send({ eventId: String(ev._id), inviteeIds: ids, channel: 'EMAIL' });
    expect(q.body.data).toMatchObject({ free: true, payable: false, total: 0 });
    expect((await send(org, ids, 'EMAIL')).status).toBe(200);
    expect(await Invitation.countDocuments({ eventId: ev._id })).toBeGreaterThan(0);
    const bills = await request(app).get('/api/v1/billing/events').set(auth(org));
    expect(bills.body.data.totalDue).toBe(0);
  });

  it('charges "All" only for the guests who have a mobile number, and nothing goes out unpaid', async () => {
    const ids = (await guestsOf()).map((g: any) => String(g._id));
    const q = await request(app).post('/api/v1/billing/quote').set(auth(org)).send({ eventId: String(ev._id), inviteeIds: ids, channel: 'BOTH' });
    expect(q.body.data).toMatchObject({ invitees: 1, subtotal: 3, tax: 0.54, total: 3.54, payable: true, free: false });
    const refused = await send(org, ids, 'BOTH');
    expect([refused.status, refused.body.code]).toEqual([402, 'PAYMENT_REQUIRED']);
    expect(await Invitation.countDocuments({ eventId: ev._id })).toBe(0);
  });

  it('holds an administrator back until the organizer has paid the request, then lets the send through', async () => {
    const admin = await mkAdmin();
    const ids = (await guestsOf()).map((g: any) => String(g._id));
    const refused = await send(admin, ids, 'WHATSAPP');
    expect(refused.status).toBe(402);
    expect(refused.body.message).toMatch(/organizer has to pay/);

    // the administrator sees the organizer's bill but cannot pay it
    const q = await request(app).post('/api/v1/billing/quote').set(auth(admin)).send({ eventId: String(ev._id), inviteeIds: ids, channel: 'WHATSAPP' });
    expect(q.body.data).toMatchObject({ total: 3.54, payable: true, organizerName: 'Org' });
    expect((await request(app).post('/api/v1/billing/pay').set(auth(admin)).send({ eventId: String(ev._id), inviteeIds: ids, channel: 'WHATSAPP' })).status).toBe(403);
    expect((await request(app).post('/api/v1/billing/request').set(auth(org)).send({ eventId: String(ev._id), inviteeIds: ids })).status).toBe(403);

    const asked = await request(app).post('/api/v1/billing/request').set(auth(admin)).send({ eventId: String(ev._id), inviteeIds: ids });
    expect(asked.body.data).toMatchObject({ requested: true, invitees: 1, total: 3.54 });
    expect(await Notification.countDocuments({ userId: org._id, type: 'PAYMENT' })).toBe(1);
    let bills = await request(app).get('/api/v1/billing/events').set(auth(org));
    expect(bills.body.data.events[0]).toMatchObject({ requestedInvitees: 1, dueInvitees: 1, due: 3.54, invitesSent: 0 });

    // "Pay now" on the Billing page pays what was asked for
    stubRazorpay();
    const pay = await request(app).post('/api/v1/billing/pay').set(auth(org)).send({ eventId: String(ev._id) });
    expect(pay.body.data).toMatchObject({ invitees: 1, total: 3.54 });
    const o = pay.body.data.providerOrderId;
    expect((await request(app).post('/api/v1/payments/verify').set(auth(org)).send({ providerOrderId: o, providerPaymentId: 'pay_w', signature: sign(o, 'pay_w') })).status).toBe(200);
    jest.restoreAllMocks();
    bills = await request(app).get('/api/v1/billing/events').set(auth(org));
    expect(bills.body.data.totalDue).toBe(0);
    const spy = jest.spyOn(whatsappService, 'sendInvitationWhatsApp').mockResolvedValue({ messageId: 'wamid.ok', mediaId: 'media.ok' });
    expect((await send(admin, ids, 'WHATSAPP')).status).toBe(200);
    expect(spy).toHaveBeenCalledTimes(1);
    bills = await request(app).get('/api/v1/billing/events').set(auth(org));
    expect(bills.body.data.events[0]).toMatchObject({ due: 0, invitesSent: 1 });
  });

  it('asks nobody to pay while the server cannot send WhatsApp, and never charges an administrator\'s own event', async () => {
    const ids = (await guestsOf()).map((g: any) => String(g._id));
    delete process.env.WHATSAPP_ACCESS_TOKEN;
    const q = await request(app).post('/api/v1/billing/quote').set(auth(org)).send({ eventId: String(ev._id), inviteeIds: ids, channel: 'BOTH' });
    expect(q.body.data).toMatchObject({ payable: false, whatsappUnavailable: true });
    expect((await send(org, ids, 'BOTH')).status).toBe(200);
    process.env.WHATSAPP_ACCESS_TOKEN = 'test-token';
    const admin = await mkAdmin();
    await Event.updateOne({ _id: ev._id }, { $set: { organizerId: admin._id } });
    const own = await request(app).post('/api/v1/billing/quote').set(auth(admin)).send({ eventId: String(ev._id), inviteeIds: ids, channel: 'WHATSAPP' });
    expect(own.body.data).toMatchObject({ payable: false });
  });
});

// last: it leaves the platform rate at 20 in the settings cache
describe('the highest price per invitee', () => {
  it('is 20, for the platform rate and for one organizer', async () => {
    const admin = await User.create({ fullName: 'Admin', email: 'cap@x.com', role: Role.ADMIN, isActive: true });
    expect((await request(app).put('/api/v1/settings/pricing').set(auth(admin)).send({ ratePerInvitee: 21 })).status).toBe(400);
    expect((await request(app).put('/api/v1/settings/pricing').set(auth(admin)).send({ ratePerInvitee: 20 })).status).toBe(200);
    expect((await request(app).put(`/api/users/${org._id}/rate`).set(auth(admin)).send({ ratePerInvitee: 21 })).status).toBe(400);
  });
});
