// Per-channel pricing: nothing is free. Email, WhatsApp, both together and printed cards each have a price per guest; adding the other
// channel costs the difference; a channel already received costs nothing. Razorpay, WhatsApp and email are stubbed.
import request from 'supertest';
import mongoose from 'mongoose';
import crypto from 'crypto';
import { MongoMemoryServer } from 'mongodb-memory-server';
import app from '../src/app';
import { User, Role } from '../src/models/User';
import { Category } from '../src/models/Category';
import { Event } from '../src/models/Event';
import { Invitee } from '../src/models/Invitee';
import { Invitation } from '../src/models/Invitation';
import { Order } from '../src/models/Order';
import { Invoice } from '../src/models/Invoice';
import { PlatformSettings } from '../src/models/PlatformSettings';
import { whatsappService } from '../src/services/whatsapp.service';
import { planCharge, ratesProblem, DEFAULT_CHANNEL_RATES } from '../src/services/channelPricing';
import { generateAccessToken } from '../src/utils/token';

jest.mock('../src/utils/email.provider', () => ({ sendEmail: jest.fn().mockResolvedValue(true), publicApiUrl: () => undefined }));
jest.setTimeout(120_000);

const auth = (u: any) => ({ Authorization: `Bearer ${generateAccessToken(String(u._id), u.role)}` });
const day = 864e5;
let mongo: MongoMemoryServer, org: any, admin: any, ev: any, n = 0;
const rates = { email: 3, whatsapp: 4, all: 5, card: 3 };

const guests = async (count: number, extra: object = {}) => (await Invitee.insertMany(Array.from({ length: count }, () => { n += 1; return { eventId: ev._id, name: `Guest ${n}`, email: `g${n}@x.com`, mobile: `98${String(10000000 + n)}`, ...extra }; }))).map((g: any) => String(g._id));
const quote = async (ids: string[], channel: string | null, who: any = org) => (await request(app).post('/api/v1/billing/quote').set(auth(who)).send({ eventId: String(ev._id), inviteeIds: ids, ...(channel ? { channel } : { purpose: 'CARDS' }) })).body.data;
const send = (ids: string[], channel: string, who: any = org, extra: object = {}) => request(app).post(`/api/v1/events/${ev._id}/invitations/send`).set(auth(who)).send({ inviteeIds: ids, channel, ...extra });
const resend = async (ids: string[], channel: string) => {
  const invitations = await Invitation.find({ eventId: ev._id, inviteeId: { $in: ids } }).select('_id');
  return request(app).post(`/api/v1/events/${ev._id}/invitations/resend`).set(auth(org)).send({ invitationIds: invitations.map((i) => String(i._id)), channel });
};
const pay = async (ids: string[] | undefined, channel: string) => {
  const fetchSpy = jest.spyOn(global, 'fetch').mockImplementation(async (_u: any, init: any) => ({ ok: true, json: async () => ({ id: `order_cp_${++n}`, amount: JSON.parse(init.body).amount, currency: 'INR' }) }) as any);
  const started = await request(app).post('/api/v1/billing/pay').set(auth(org)).send({ eventId: String(ev._id), ...(ids ? { inviteeIds: ids, channel } : {}) });
  fetchSpy.mockRestore();
  expect(started.status).toBe(201);
  const o = started.body.data.providerOrderId;
  const signature = crypto.createHmac('sha256', 'rzp_test_secret').update(`${o}|pay_${n}`).digest('hex');
  expect((await request(app).post('/api/v1/payments/verify').set(auth(org)).send({ providerOrderId: o, providerPaymentId: `pay_${n}`, signature })).status).toBe(200);
  return started.body.data;
};
const bill = async () => (await request(app).get('/api/v1/billing/events').set(auth(org))).body.data.events[0];

beforeAll(async () => { mongo = await MongoMemoryServer.create(); await mongoose.connect(mongo.getUri()); });
afterAll(async () => { await mongoose.disconnect(); await mongo.stop(); });
beforeEach(async () => {
  process.env.RAZORPAY_KEY_ID = 'rzp_test_key';
  process.env.RAZORPAY_KEY_SECRET = 'rzp_test_secret';
  process.env.WHATSAPP_ACCESS_TOKEN = 'test-token';
  await Promise.all([User, Category, Event, Invitee, Invitation, Order, Invoice, PlatformSettings].map((m: any) => m.deleteMany({})));
  org = await User.create({ fullName: 'Asha Org', email: 'asha@x.com', phone: '919800000001', role: Role.ORGANIZER, isActive: true });
  admin = await User.create({ fullName: 'Admin', email: 'root@x.com', role: Role.ADMIN, isActive: true });
  const cat = await Category.create({ name: 'Corporate', isActive: true });
  ev = await Event.create({ organizerId: org._id, title: 'Summit', description: 'd', categoryId: cat._id, format: 'PHYSICAL', status: 'PUBLISHED', contactNumber: '9007000891', location: { address: 'Kolkata' }, schedule: { start: new Date(Date.now() + 10 * day), end: new Date(Date.now() + 11 * day) } });
  await request(app).put('/api/v1/settings/pricing').set(auth(admin)).send({ channelRates: rates }).expect(200);
  jest.spyOn(whatsappService, 'sendInvitationWhatsApp').mockResolvedValue({ messageId: 'wamid.ok', mediaId: 'media.ok' });
});
afterEach(() => jest.restoreAllMocks());

describe('the price rules', () => {
  it('defaults to Email 3, WhatsApp 4, both 5, card 3, and "both" must cost more than either', () => {
    expect(DEFAULT_CHANNEL_RATES).toEqual({ email: 3, whatsapp: 4, all: 5, card: 3 });
    expect(ratesProblem({ email: 3, whatsapp: 4, all: 4, card: 3 })).toMatch(/higher/);
    expect(ratesProblem(rates)).toBeNull();
  });

  it('charges the difference for the second channel and nothing for a channel already received', () => {
    const plan = planCharge([
      { have: { e: true, w: false, c: false }, want: { e: false, w: true, c: false } },
      { have: { e: false, w: true, c: false }, want: { e: false, w: true, c: false } }
    ], rates, 0);
    expect(plan).toMatchObject({ selected: 1, invitees: 1, billable: 200, lines: [{ label: 'Upgrade to Email + WhatsApp', count: 1, rate: 2, amount: 2 }] });
  });

  it('only an administrator sets prices', async () => {
    expect((await request(app).put('/api/v1/settings/pricing').set(auth(org)).send({ channelRates: rates })).status).toBe(403);
    expect((await request(app).put(`/api/users/${org._id}/rate`).set(auth(org)).send({ channelRates: rates })).status).toBe(403);
    expect((await request(app).put('/api/v1/settings/pricing').set(auth(admin)).send({ channelRates: { ...rates, all: 3 } })).status).toBe(400);
  });
});

describe('sending', () => {
  it('quotes each channel at its own price, and email is not sent unpaid', async () => {
    const ids = await guests(2);
    expect(await quote(ids, 'EMAIL')).toMatchObject({ payable: true, free: false, rate: 3, subtotal: 6, tax: 1.08, total: 7.08 });
    expect(await quote(ids, 'WHATSAPP')).toMatchObject({ rate: 4, subtotal: 8 });
    expect(await quote(ids, 'BOTH')).toMatchObject({ rate: 5, subtotal: 10 });
    const refused = await send(ids, 'EMAIL');
    expect(refused.status).toBe(402);
    expect(await Invitation.countDocuments({ eventId: ev._id })).toBe(0);
  });

  it('after paying for email, adding WhatsApp costs the difference up to both; an already-sent guest is not resent', async () => {
    const ids = await guests(2);
    await pay(ids, 'EMAIL');
    expect((await send(ids, 'EMAIL')).status).toBe(200);
    // a guest who received the invitation is never sent it again (and so never charged again)
    expect((await resend(ids, 'EMAIL')).status).toBe(409);
    // Resend is for a guest whose sending failed
    await Invitee.updateMany({ _id: { $in: ids } }, { invitationStatus: 'FAILED' });
    expect((await resend(ids, 'EMAIL')).status).toBe(200);
    await Invitee.updateMany({ _id: { $in: ids } }, { invitationStatus: 'FAILED' });
    expect(await quote(ids, 'WHATSAPP')).toMatchObject({ subtotal: 4, lines: [{ label: 'Upgrade to Email + WhatsApp', count: 2, rate: 2, amount: 4 }] });
    expect((await resend(ids, 'WHATSAPP')).status).toBe(402);
    await pay(ids, 'WHATSAPP');
    expect((await resend(ids, 'WHATSAPP')).status).toBe(200);
    expect(await quote(ids, 'BOTH')).toMatchObject({ payable: false, subtotal: 0 });
    expect(await bill()).toMatchObject({ invitesSent: 2, dueInvitees: 0, due: 0 });
  });

  it('charges "both" at the email price for a guest with no mobile number', async () => {
    const ids = await guests(1, { mobile: undefined });
    expect(await quote(ids, 'BOTH')).toMatchObject({ subtotal: 3 });
  });

  it('printed cards have their own price, not covered by an invitation payment', async () => {
    const ids = await guests(1);
    await pay(ids, 'BOTH');
    expect((await send(ids, 'BOTH')).status).toBe(200);
    expect(await quote(ids, null)).toMatchObject({ payable: true, rate: 3, subtotal: 3 });
  });

  it('Digital + Print: paid once on sending; the cards are then downloaded with no second payment', async () => {
    await Event.updateOne({ _id: ev._id }, { invitationType: 'BOTH' });
    ev = await Event.findById(ev._id);
    const ids = await guests(2);
    // cards come after sending (the download refuses unsent guests), so the send is the one payment
    const plan = () => request(app).post(`/api/v1/events/${ev._id}/invitation-cards/plan`).set(auth(org)).send({ inviteeIds: ids });
    expect((await plan()).body.code).toBe('INVITATIONS_NOT_SENT');
    expect(await quote(ids, 'WHATSAPP')).toMatchObject({ payable: true, subtotal: 8 });
    await pay(ids, 'WHATSAPP');
    expect((await send(ids, 'WHATSAPP')).status).toBe(200);
    expect(await quote(ids, null)).toMatchObject({ payable: false, subtotal: 0 });
    const planned = await plan();
    expect(planned.status).toBeLessThan(300);
    expect(planned.body.data.total).toBe(2);
    // marking the cards made does not put anything on the bill
    await Invitee.updateMany({ _id: { $in: ids } }, { cardDownloadedAt: new Date() });
    expect(await bill()).toMatchObject({ dueInvitees: 0, due: 0 });
  });

  it('keeps an event\'s prices once something was sent; an event with nothing sent follows the new ones', async () => {
    const ids = await guests(1);
    await pay(ids, 'EMAIL');
    await send(ids, 'EMAIL');
    await request(app).put('/api/v1/settings/pricing').set(auth(admin)).send({ channelRates: { email: 6, whatsapp: 7, all: 9, card: 6 } }).expect(200);
    const more = await guests(1);
    expect(await quote(more, 'EMAIL')).toMatchObject({ rate: 3 });
  });

  it('uses the organizer\'s own price per channel', async () => {
    await request(app).put(`/api/users/${org._id}/rate`).set(auth(admin)).send({ channelRates: { email: 1, whatsapp: 2, all: 2.5, card: 1 } }).expect(200);
    const ids = await guests(2);
    expect(await quote(ids, 'EMAIL')).toMatchObject({ rate: 1, subtotal: 2 });
    expect((await request(app).get('/api/v1/billing/rate').set(auth(org))).body.data).toMatchObject({ custom: true, rates: { email: 1, whatsapp: 2, all: 2.5, card: 1 } });
  });
});

describe('an administrator sending for the organizer', () => {
  it('Pay Later sends by email on credit and shows it due; Pay Now asks the organizer for that channel', async () => {
    const ids = await guests(3);
    expect((await send(ids, 'EMAIL', admin)).status).toBe(402);
    expect((await send(ids, 'EMAIL', admin, { payLater: true })).status).toBe(200);
    expect(await bill()).toMatchObject({ dueInvitees: 3, due: 10.62 });
    // a payment for new guests is not eaten by the debt
    const more = await guests(1);
    await pay(more, 'EMAIL');
    expect((await send(more, 'EMAIL')).status).toBe(200);
    expect(await bill()).toMatchObject({ dueInvitees: 3, due: 10.62 });
    const asked = await guests(2);
    const req = await request(app).post('/api/v1/billing/request').set(auth(admin)).send({ eventId: String(ev._id), inviteeIds: asked, channel: 'BOTH' });
    expect(req.body.data).toMatchObject({ requested: true, subtotal: 10 });
    expect(await bill()).toMatchObject({ requestedInvitees: 2, dueSubtotal: 19 });
    await pay(undefined, 'BOTH');
    expect(await bill()).toMatchObject({ due: 0 });
    expect((await send(asked, 'BOTH')).status).toBe(200);
  });

  it('Payment Settled records what is owed with the guests about to be invited', async () => {
    const ids = await guests(2);
    const settled = await request(app).post('/api/v1/billing/settle').set(auth(admin)).send({ eventId: String(ev._id), inviteeIds: ids, channel: 'EMAIL' });
    expect(settled.body.data).toMatchObject({ subtotal: 6, total: 7.08 });
    expect((await send(ids, 'EMAIL', admin)).status).toBe(200);
  });
});

describe('events from before per-channel prices', () => {
  it('keep the old rules: one that already sent something still sends email without payment', async () => {
    const [old] = await guests(1);
    await Invitation.create({ eventId: ev._id, inviteeId: old, channel: 'EMAIL', status: 'SENT', emailStatus: 'SENT', tokenHash: 'before' });
    const more = await guests(1);
    expect(await quote(more, 'EMAIL')).toMatchObject({ payable: false, pricingModel: 'SINGLE' });
    expect((await send(more, 'EMAIL')).status).toBe(200);
  });
});
