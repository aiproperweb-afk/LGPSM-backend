import request from 'supertest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import app from '../src/app';
import { User, Role, AuthProvider } from '../src/models/User';
import { Event } from '../src/models/Event';
import { Invitee } from '../src/models/Invitee';
import { Invoice } from '../src/models/Invoice';
import { SystemUserAssignment } from '../src/models/SystemUserAssignment';
import { generateAccessToken } from '../src/utils/token';
import { hashPassword } from '../src/utils/password';
import * as email from '../src/utils/email.provider';

let mongo: MongoMemoryServer;
beforeAll(async () => { mongo = await MongoMemoryServer.create(); await mongoose.connect(mongo.getUri()); });
afterAll(async () => { await mongoose.disconnect(); await mongo.stop(); });
beforeEach(async () => { await mongoose.connection.db!.dropDatabase(); jest.restoreAllMocks(); });

const PASSWORD = 'Str0ng!Pass';
const auth = (u: any) => ({ Authorization: `Bearer ${generateAccessToken(String(u._id), u.role)}` });
const person = async (over: Record<string, any> = {}) =>
  User.create({ fullName: 'Asha Rao', email: 'asha@x.com', role: Role.ORGANIZER, passwordHash: await hashPassword(PASSWORD), ...over });
const eventOf = (organizerId: any) =>
  Event.collection.insertOne({ organizerId, title: 'Annual Meet', status: 'PUBLISHED', schedule: { start: new Date(Date.now() + 86400000), end: new Date(Date.now() + 90000000) } });
const invoiceOf = (userId: any, eventId: any) =>
  Invoice.create({ invoiceNumber: 'INV-1', paymentId: new mongoose.Types.ObjectId(), userId, eventId, subtotal: 10, total: 11.8 });
const del = (u: any, body: object) => request(app).post('/api/users/me/deletion').set(auth(u)).send(body);

it('refuses a wrong or missing password and changes nothing', async () => {
  const org = await person();
  for (const body of [{ password: 'nope' }, {}]) {
    const res = await del(org, body);
    expect([res.status, res.body.message]).toEqual([400, 'The password is not correct.']);
  }
  expect(await User.countDocuments()).toBe(1);
  expect((await request(app).get('/api/users/me/deletion')).status).toBe(401);
});

it('erases an organizer and their data, keeps the invoices, and leaves others alone', async () => {
  const org = await person();
  const staff = await person({ email: 'staff@x.com', role: Role.SYSTEM_USER, createdBy: org._id });
  const other = await person({ email: 'other@x.com', fullName: 'Other Org' });
  const eventId = (await eventOf(org._id)).insertedId;
  const otherEventId = (await eventOf(other._id)).insertedId;
  await Invitee.collection.insertMany([{ eventId, name: 'Guest' }, { eventId: otherEventId, name: 'Theirs' }]);
  await invoiceOf(org._id, eventId);

  const info = await request(app).get('/api/users/me/deletion').set(auth(org));
  expect(info.body.data).toMatchObject({ confirmWith: 'password', events: 1, openEvents: 1, invitees: 1, systemUsers: 1, amountDue: 0 });

  expect((await del(org, { password: PASSWORD })).status).toBe(200);
  expect((await User.find().distinct('_id')).map(String)).toEqual([String(other._id)]);
  expect(await User.findById(staff._id)).toBeNull();
  expect(await Event.countDocuments()).toBe(1);
  expect(await Invitee.collection.countDocuments()).toBe(1);
  expect(await Invoice.findOne().lean()).toMatchObject({ billedName: 'Asha Rao', eventName: 'Annual Meet' });
  expect((await request(app).get('/api/users/profile').set(auth(org))).status).toBe(401);
  // the same email can sign up again
  await person();
});

it('asks an account without a password for the emailed code', async () => {
  const sent = jest.spyOn(email, 'sendEmail').mockResolvedValue(true as any);
  const org = await person({ passwordHash: undefined, authProvider: AuthProvider.GOOGLE });
  expect((await request(app).get('/api/users/me/deletion').set(auth(org))).body.data.confirmWith).toBe('code');
  expect((await request(app).post('/api/users/me/deletion/code').set(auth(org))).status).toBe(200);
  const code = /letter-spacing:8px">(\d+)</.exec(String(sent.mock.calls[0][2]))![1];
  expect((await del(org, { code: code === '000000' ? '111111' : '000000' })).status).toBe(400);
  expect(await User.countDocuments()).toBe(1);
  expect((await del(org, { code })).status).toBe(200);
  expect(await User.countDocuments()).toBe(0);
});

it('removes a system user\'s personal details and assignments, not the organizer\'s data', async () => {
  const org = await person({ email: 'boss@x.com' });
  const staff = await person({ role: Role.SYSTEM_USER, createdBy: org._id, phone: '919999999999' });
  const eventId = (await eventOf(org._id)).insertedId;
  await SystemUserAssignment.collection.insertOne({ userId: staff._id, eventId });

  expect((await del(staff, { password: PASSWORD })).status).toBe(200);
  const gone: any = await User.findById(staff._id).lean();
  expect([gone.fullName, gone.email, gone.phone, gone.passwordHash, gone.isActive]).toEqual(['Deleted user', `deleted-${staff._id}@deleted.invalid`, undefined, undefined, false]);
  expect(await SystemUserAssignment.countDocuments()).toBe(0);
  expect(await Event.countDocuments()).toBe(1);
});

it('does not let an administrator delete themselves', async () => {
  const admin = await person({ role: Role.ADMIN });
  expect((await del(admin, { password: PASSWORD })).status).toBe(403);
  expect(await User.countDocuments()).toBe(1);
});

it('does not count staff who already deleted themselves in the organizer warning', async () => {
  const org = await person();
  const staff = await person({ email: 'staff@x.com', role: Role.SYSTEM_USER, createdBy: org._id });
  expect((await del(staff, { password: PASSWORD })).status).toBe(200);
  const info = await request(app).get('/api/users/me/deletion').set(auth(org));
  expect(info.body.data.systemUsers).toBe(0);
});
