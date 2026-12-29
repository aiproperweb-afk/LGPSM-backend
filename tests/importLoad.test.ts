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
import { createSlots } from '../src/utils/importSlots';
import { saveGuests } from '../src/utils/saveGuests';

// Large lists from many organizers at once: changed guests are written together, and only a few files are worked on at a time
jest.setTimeout(60_000);
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

describe('taking turns', () => {
  const held = (log: string[], name: string) => { let done!: () => void; const p = new Promise<void>((r) => { done = r; }); return { job: async () => { log.push(name); await p; }, done }; };

  it('runs a few at once, then the smallest waiting job, equal ones in order', async () => {
    const slots = createSlots(1, 60_000); const log: string[] = [];
    const [a, big, small1, small2] = ['a', 'big', 'small1', 'small2'].map((n) => held(log, n));
    const all = [slots.run(9, a.job), slots.run(9, big.job), slots.run(1, small1.job), slots.run(1, small2.job)];
    await tick(); expect(log).toEqual(['a']);
    a.done(); await tick(); expect(log).toEqual(['a', 'small1']);
    small1.done(); await tick(); small2.done(); await tick(); big.done();
    await Promise.all(all);
    expect(log).toEqual(['a', 'small1', 'small2', 'big']);
  });

  it('gives the place back when a job fails, and never leaves a job waiting for ever', async () => {
    const slots = createSlots(1, 30); const log: string[] = [];
    await expect(slots.run(1, async () => { throw new Error('bad file'); })).rejects.toThrow('bad file');
    const stuck = held(log, 'stuck');
    const first = slots.run(1, stuck.job);
    await slots.run(1, async () => { log.push('next'); }); // starts after the longest wait although the first never ended
    expect(log).toEqual(['stuck', 'next']);
    stuck.done(); await first;
    await slots.run(1, async () => { log.push('after'); });
    expect(log).toEqual(['stuck', 'next', 'after']);
  });
});

describe('saving many guests together', () => {
  let mongo: MongoMemoryServer; let org: any, auth: { Authorization: string };
  const newEvent = () => Event.create({ organizerId: org._id, title: 'E', description: 'd', categoryId: new mongoose.Types.ObjectId(), format: 'PHYSICAL', location: { type: 'Point', address: 'x', coordinates: [0, 0] } as any, schedule: { start: new Date(Date.now() + 3600e3), end: new Date(Date.now() + 7200e3) }, status: 'PUBLISHED' });
  const sheet = (n: number, guests: string, company?: string) => { const wb = xlsx.utils.book_new(); xlsx.utils.book_append_sheet(wb, xlsx.utils.aoa_to_sheet([['Name', 'Email', 'Mobile', 'No of Guests', 'Company Name'], ...Array.from({ length: n }, (_, i) => [`Guest ${i}`, `g${i}@load.test`, company ? String(9000000000 + i) : '', guests, company ?? ''])]), 'I'); return xlsx.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer; };
  const upload = (event: any, file: Buffer, fields: Record<string, string> = {}) => { let r = supertest(app).post(`/api/v1/events/${event._id}/invitees/import`).set(auth).field('mode', fields.mode || 'APPEND'); if (fields.sessionId) r = r.field('sessionId', fields.sessionId); return r.attach('file', file, 'g.xlsx'); };

  beforeAll(async () => {
    mongo = await MongoMemoryServer.create();
    await mongoose.connect(mongo.getUri());
    await Invitee.init();
    org = await User.create({ fullName: 'Org', email: 'org@load.test', role: Role.ORGANIZER, passwordHash: 'x', isActive: true });
    auth = { Authorization: `Bearer ${generateAccessToken(String(org._id), org.role)}` };
  });
  afterEach(() => jest.restoreAllMocks());
  afterAll(async () => { await mongoose.disconnect(); await mongo.stop(); });

  it('a list uploaded again updates every guest, phone key included, without one call per guest', async () => {
    const event = await newEvent();
    await upload(event, sheet(1100, '1'));
    const single = jest.spyOn(Invitee.prototype as any, 'save');
    const res = await upload(event, sheet(1100, '3', 'Acme'));
    expect(res.status).toBe(200);
    expect([res.body.data.updated, res.body.data.imported]).toEqual([1100, 0]);
    expect(single).not.toHaveBeenCalled();
    expect(await Invitee.countDocuments({ eventId: event._id })).toBe(1100);
    expect(await Invitee.countDocuments({ eventId: event._id, guestCount: 3, companyName: 'Acme', mobileKey: { $gt: '' } })).toBe(1100);
  });

  it('saving many guests at once keeps the comparison phone number in step and still refuses invalid guests', async () => {
    const event = await newEvent();
    await Invitee.create(['a', 'b'].map((n, i) => ({ eventId: event._id, name: `Guest ${n}`, email: `${n}@key.test`, mobile: `987654321${i}`, sessionAccess: [] })));
    const read = await Invitee.find({ eventId: event._id }).sort({ email: 1 });
    read.forEach((g, i) => { g.mobile = `912345678${i}`; });
    await saveGuests(read);
    const after: any[] = await Invitee.find({ eventId: event._id }).select('+mobileKey').sort({ email: 1 }).lean();
    expect(after.map((g) => g.mobileKey.slice(-10))).toEqual(['9123456780', '9123456781']);
    const [one] = await Invitee.find({ eventId: event._id }).sort({ email: 1 });
    one.name = '';
    await expect(saveGuests([one])).rejects.toMatchObject({ name: 'ValidationError' });
  });

  it('a guest who answered while the list was being read keeps the answer and still gets the update', async () => {
    const event = await newEvent();
    const sid = new mongoose.Types.ObjectId();
    const made = await Invitee.create(['a', 'b', 'c'].map((n) => ({ eventId: event._id, name: `Guest ${n}`, email: `${n}@race.test`, sessionAccess: [] })));
    const read = await Invitee.find({ eventId: event._id });
    await Invitee.collection.updateOne({ _id: made[1]._id as any }, { $set: { rsvpStatus: 'ACCEPTED' }, $inc: { __v: 1 } });
    read.forEach((g) => { g.guestCount = 4; g.sessionAccess = [{ sessionId: sid, allowed: true }] as any; });
    await saveGuests(read);
    const after = await Invitee.find({ eventId: event._id }).sort({ email: 1 });
    expect(after.map((g) => [g.guestCount, g.rsvpStatus, g.sessionAccess.map((a) => String(a.sessionId))])).toEqual([[4, 'PENDING', [String(sid)]], [4, 'ACCEPTED', [String(sid)]], [4, 'PENDING', [String(sid)]]]);
  });

  it('replacing one session\'s list takes the others out of that session only', async () => {
    const event = await newEvent();
    const mk = (name: string) => Session.create({ eventId: event._id, name, schedule: event.schedule, accessControl: 'ONLY_ONCE', inviteeSource: 'NEW_LIST' } as any);
    const [one, two]: any[] = [await mk('One'), await mk('Two')];
    await upload(event, sheet(20, '1'));
    const res = await upload(event, sheet(5, '1'), { mode: 'REPLACE', sessionId: String(one._id) });
    expect([res.status, res.body.data.updated, res.body.data.removed]).toEqual([200, 5, 15]);
    const inSession = (s: any) => Invitee.countDocuments({ eventId: event._id, sessionAccess: { $elemMatch: { sessionId: s._id, allowed: true } } });
    expect([await inSession(one), await inSession(two)]).toEqual([5, 20]);
  });
});
