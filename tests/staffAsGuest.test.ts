import mongoose from 'mongoose';
import supertest from 'supertest';
import xlsx from 'xlsx';
import { MongoMemoryServer } from 'mongodb-memory-server';
import app from '../src/app';
import { User, Role } from '../src/models/User';
import { Event } from '../src/models/Event';
import { Session } from '../src/models/Session';
import { Invitee } from '../src/models/Invitee';
import { generateAccessToken } from '../src/utils/token';
import { withGuests } from './helpers/withGuests';

// The people working an event eat there too: a system user must be able to be on the guest list under the same name, email and mobile.
const request = supertest(app);
jest.setTimeout(60_000);

describe('a system user who is also a guest', () => {
  let mongo: MongoMemoryServer; let event: any, session: any, auth: { Authorization: string };
  const staff = (name: string, email: string, phone: string) => request.post('/api/users').set(auth).send({ fullName: name, email, phone, password: 'StaffPass123!', role: 'SYSTEM_USER' });
  const guest = (name: string, email: string, phone: string) => request.post(`/api/v1/events/${event._id}/invitees`).set(auth).send({ name, email, phone, sessionId: String(session._id), allowedSessions: [String(session._id)] });
  const assign = (userId: string) => request.post(`/api/v1/events/${event._id}/assignments`).set(auth).send({ userId, sessionIds: [String(session._id)] });

  beforeAll(async () => {
    mongo = await MongoMemoryServer.create();
    await mongoose.connect(mongo.getUri());
    const org: any = await User.create({ fullName: 'Org', email: 'org@meal.test', role: Role.ORGANIZER, passwordHash: 'x', isActive: true });
    auth = { Authorization: `Bearer ${generateAccessToken(String(org._id), org.role)}` };
    const schedule = { start: new Date(Date.now() + 3600e3), end: new Date(Date.now() + 7200e3) };
    event = await Event.create({ organizerId: org._id, title: 'E', description: 'd', categoryId: new mongoose.Types.ObjectId(), format: 'PHYSICAL', location: { type: 'Point', address: 'x', coordinates: [0, 0] } as any, schedule, status: 'PUBLISHED' });
    session = await Session.create({ eventId: event._id, name: 'Lunch', schedule });
  });
  afterAll(async () => { await mongoose.disconnect(); await mongo.stop(); });

  it('system user first, then added as a guest by hand', async () => {
    const user = await staff('Asha Roy', 'asha@meal.test', '9876500011');
    expect(user.status).toBe(201);
    expect((await assign(user.body.data._id)).status).toBe(201);
    expect((await guest('Asha Roy', 'asha@meal.test', '9876500011')).status).toBe(201);
  });

  it('guest first, then added and assigned as a system user', async () => {
    expect((await guest('Bimal Das', 'bimal@meal.test', '9876500012')).status).toBe(201);
    const user = await staff('Bimal Das', 'bimal@meal.test', '9876500012');
    expect(user.status).toBe(201);
    expect((await assign(user.body.data._id)).status).toBe(201);
  });

  it('system user uploaded in an Excel guest list', async () => {
    expect((await staff('Chitra Sen', 'chitra@meal.test', '9876500013')).status).toBe(201);
    const wb = xlsx.utils.book_new();
    xlsx.utils.book_append_sheet(wb, xlsx.utils.aoa_to_sheet(withGuests([['Name', 'Email', 'Mobile'], ['Chitra Sen', 'chitra@meal.test', '9876500013']])), 'I');
    const res = await request.post(`/api/v1/events/${event._id}/invitees/import`).set(auth).field('mode', 'APPEND').field('sessionId', String(session._id))
      .attach('file', xlsx.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer, 'guests.xlsx');
    expect(res.status).toBeLessThan(300);
    expect(await Invitee.countDocuments({ eventId: event._id, email: 'chitra@meal.test' })).toBe(1);
  });
});
