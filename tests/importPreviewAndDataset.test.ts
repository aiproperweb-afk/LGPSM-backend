import mongoose from 'mongoose';
import supertest from 'supertest';
import xlsx from 'xlsx';
import { MongoMemoryServer } from 'mongodb-memory-server';
import app from '../src/app';
import { User, Role } from '../src/models/User';
import { Event } from '../src/models/Event';
import { Session } from '../src/models/Session';
import { generateAccessToken } from '../src/utils/token';
import { withGuests } from './helpers/withGuests';

// The upload window asks for two previews at once, and the preview list must name the dataset that is being looked at.
const request = supertest(app);
jest.setTimeout(60_000);

describe('upload previews and the dataset column', () => {
  let mongo: MongoMemoryServer; let event: any, first: any, second: any, auth: { Authorization: string };
  const sheet = (rows: (string | number)[][]) => { const wb = xlsx.utils.book_new(); xlsx.utils.book_append_sheet(wb, xlsx.utils.aoa_to_sheet(withGuests(rows)), 'I'); return xlsx.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer; };
  const rows = [['Name', 'Email', 'Mobile'], ['Guest One', 'one@imp.test', ''], ['Guest Two', 'two@imp.test', '']];
  const upload = (sessionId: string, extra: Record<string, string> = {}) => {
    let r = request.post(`/api/v1/events/${event._id}/invitees/import`).set(auth).field('mode', 'APPEND').field('sessionId', sessionId);
    for (const [k, v] of Object.entries(extra)) r = r.field(k, v);
    return r.attach('file', sheet(rows), 'guests.xlsx');
  };
  const lists = async () => (await request.get(`/api/v1/events/${event._id}/invitees/sets`).set(auth)).body.data.sets;
  const members = async (setId: string) => (await request.get(`/api/v1/events/${event._id}/invitees/sets/${setId}/members`).set(auth)).body.data.members;

  beforeAll(async () => {
    mongo = await MongoMemoryServer.create();
    await mongoose.connect(mongo.getUri());
    const org: any = await User.create({ fullName: 'Org', email: 'org@set.test', role: Role.ORGANIZER, passwordHash: 'x', isActive: true });
    auth = { Authorization: `Bearer ${generateAccessToken(String(org._id), org.role)}` };
    const schedule = { start: new Date(Date.now() + 3600e3), end: new Date(Date.now() + 7200e3) };
    event = await Event.create({ organizerId: org._id, title: 'E', description: 'd', categoryId: new mongoose.Types.ObjectId(), format: 'PHYSICAL', location: { type: 'Point', address: 'x', coordinates: [0, 0] } as any, schedule, status: 'PUBLISHED' });
    first = await Session.create({ eventId: event._id, name: 'Entry', schedule });
    second = await Session.create({ eventId: event._id, name: 'Dinner', schedule });
  });
  afterAll(async () => { await mongoose.disconnect(); await mongo.stop(); });

  it('two previews sent at the same moment both answer, with the one-upload guard on', async () => {
    process.env.ENABLE_RATE_LIMIT_TESTS = 'true';
    try {
      const both = await Promise.all([upload(String(first._id), { dryRun: 'true' }), upload(String(first._id), { dryRun: 'true' })]);
      expect(both.map((r) => r.status)).toEqual([200, 200]);
    } finally { delete process.env.ENABLE_RATE_LIMIT_TESTS; }
  });

  it('a list shows its own name for every guest in it, also guests first uploaded to another session', async () => {
    expect((await upload(String(first._id))).status).toBe(200);
    expect((await upload(String(second._id))).status).toBe(200);
    const sets = await lists();
    const dinner = sets.find((s: any) => /^Dinner/.test(s.name));
    const entry = sets.find((s: any) => /^Entry/.test(s.name));
    expect((await members(dinner.id)).map((m: any) => m.setName)).toEqual([dinner.name, dinner.name]);
    expect((await members(entry.id)).map((m: any) => m.setName)).toEqual([entry.name, entry.name]);
    for (const m of await members('all')) expect(m.setName).toBe(`${entry.name}, ${dinner.name}`);
  });
});
