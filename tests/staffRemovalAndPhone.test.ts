import mongoose from 'mongoose';
import supertest from 'supertest';
import { MongoMemoryServer } from 'mongodb-memory-server';
import app from '../src/app';
import { User, Role } from '../src/models/User';
import { Event } from '../src/models/Event';
import { SystemUserAssignment } from '../src/models/SystemUserAssignment';
import { generateAccessToken } from '../src/utils/token';
import { hashPassword } from '../src/utils/password';

// Audit 2026-12-06: removed staff came back with their old assignments; two staff could share one mobile number.
const request = supertest(app);
jest.setTimeout(60_000);

describe('staff removal clears access, ', () => {
  let mongo: MongoMemoryServer; let org: any, event: any;
  const bearer = () => ({ Authorization: `Bearer ${generateAccessToken(String(org._id), org.role)}` });
  const add = (n: string, email: string, phone: string) => request.post('/api/users').set(bearer()).send({ fullName: n, email, phone, password: 'Staff#2026ok', role: 'SYSTEM_USER' });

  beforeAll(async () => {
    mongo = await MongoMemoryServer.create();
    await mongoose.connect(mongo.getUri());
    org = await User.create({ fullName: 'Org', email: 'org@d.test', role: Role.ORGANIZER, passwordHash: await hashPassword('x'), isActive: true, isEmailVerified: true });
    event = await Event.create({ organizerId: org._id, title: 'A', description: 'd', categoryId: new mongoose.Types.ObjectId(), format: 'PHYSICAL', location: { type: 'Point', address: 'x', coordinates: [0, 0] } as any, schedule: { start: new Date(Date.now() - 3600e3), end: new Date(Date.now() + 86400e3) }, status: 'PUBLISHED' });
  });
  afterAll(async () => { await mongoose.disconnect(); await mongo.stop(); });

  it('deleting a staff member removes their assignments, and adding them again does not bring them back', async () => {
    const created = await add('Uma', 'uma@d.test', '9830055555');
    expect(created.status).toBe(201);
    const id = created.body.data._id;
    await SystemUserAssignment.create({ userId: id, eventId: event._id, sessionIds: [], assignedBy: org._id });
    expect((await request.delete(`/api/users/${id}`).set(bearer())).status).toBe(200);
    expect(await SystemUserAssignment.countDocuments({ userId: id })).toBe(0);
    const again = await add('Uma', 'uma@d.test', '9830055555');
    expect(again.status).toBe(201);
    expect(String(again.body.data._id)).toBe(String(id));
    expect(await SystemUserAssignment.countDocuments({ userId: id })).toBe(0);
  });
});
