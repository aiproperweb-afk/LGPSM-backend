import mongoose from 'mongoose';
import supertest from 'supertest';
import { MongoMemoryServer } from 'mongodb-memory-server';
import app from '../src/app';
import { User, Role } from '../src/models/User';
import { Event } from '../src/models/Event';
import { Session } from '../src/models/Session';
import { Invitee } from '../src/models/Invitee';
import { generateAccessToken } from '../src/utils/token';

// Audit 2026-12-06: adding a guest who is already on the event to another session was refused; it must add the session instead.
const request = supertest(app);
jest.setTimeout(60_000);

describe('the same guest can be added to another session, never twice to one', () => {
  let mongo: MongoMemoryServer; let org: any, event: any, s1: any, s2: any;
  const bearer = () => ({ Authorization: `Bearer ${generateAccessToken(String(org._id), org.role)}` });
  const add = (body: any) => request.post(`/api/v1/events/${event._id}/invitees`).set(bearer()).send(body);
  const sa = (s: any) => [{ sessionId: String(s._id), allowed: true }];

  beforeAll(async () => {
    mongo = await MongoMemoryServer.create();
    await mongoose.connect(mongo.getUri());
    org = await User.create({ fullName: 'Org', email: 'o@d.test', role: Role.ORGANIZER, passwordHash: 'x', isActive: true, isEmailVerified: true });
    const start = new Date(Date.now() + 86400e3); const end = new Date(Date.now() + 2 * 86400e3);
    event = await Event.create({ organizerId: org._id, title: 'E', description: 'd', categoryId: new mongoose.Types.ObjectId(), format: 'PHYSICAL', location: { type: 'Point', address: 'x', coordinates: [0, 0] } as any, schedule: { start, end }, status: 'PUBLISHED' });
    s1 = await Session.create({ eventId: event._id, name: 'A', schedule: { start, end } });
    s2 = await Session.create({ eventId: event._id, name: 'B', schedule: { start, end } });
  });
  afterAll(async () => { await mongoose.disconnect(); await mongo.stop(); });

  it('adds the second session to the existing guest and keeps the total', async () => {
    const first = await add({ name: 'Bina', email: 'bina@g.test', mobile: '9830000002', guestCount: 2, sessionAccess: sa(s1) });
    expect(first.status).toBe(201);
    const again = await add({ name: 'Bina', email: 'bina@g.test', mobile: '9830000002', guestCount: 2, sessionAccess: sa(s1) });
    expect(again.status).toBe(409);
    const second = await add({ name: 'Bina', email: 'bina@g.test', mobile: '9830000002', guestCount: 2, sessionAccess: sa(s2) });
    expect(second.status).toBeLessThan(300);
    expect(await Invitee.countDocuments({ eventId: event._id })).toBe(1);
    const g: any = await Invitee.findOne({ eventId: event._id }).lean();
    expect(g.sessionAccess.map((x: any) => String(x.sessionId)).sort()).toEqual([String(s1._id), String(s2._id)].sort());
  });

  it('a guest with access to every session is a real duplicate', async () => {
    expect((await add({ name: 'Race', email: 'race@g.test', guestCount: 1 })).status).toBe(201);
    expect((await add({ name: 'Race', email: 'race@g.test', guestCount: 1, sessionAccess: sa(s2) })).status).toBe(409);
  });

  it('a guest whose only session was deleted (before any invitation) goes with it and is no longer counted', async () => {
    const only = await Session.create({ eventId: event._id, name: 'Only', schedule: event.schedule });
    const before = await request.get(`/api/v1/reports/events/${event._id}`).set(bearer());
    const base = before.body.data.totalInvitees;
    expect((await add({ name: 'Orphan', email: 'orphan@g.test', guestCount: 1, sessionAccess: sa(only) })).status).toBe(201);
    expect((await request.get(`/api/v1/reports/events/${event._id}`).set(bearer())).body.data.totalInvitees).toBe(base + 1);
    expect((await request.delete(`/api/v1/sessions/${only._id}`).set(bearer())).status).toBeLessThan(300);
    expect(await Invitee.countDocuments({ eventId: event._id, email: 'orphan@g.test' })).toBe(0); // set aside with the session (nobody had been invited)
    expect(await Invitee.countDocuments({ eventId: event._id, email: 'orphan@g.test' }).setOptions({ includeArchived: true } as any)).toBe(1); // never erased
    expect((await request.get(`/api/v1/reports/events/${event._id}`).set(bearer())).body.data.totalInvitees).toBe(base);
  });
});
