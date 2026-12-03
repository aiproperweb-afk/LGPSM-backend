import mongoose from 'mongoose';
import supertest from 'supertest';
import xlsx from 'xlsx';
import { MongoMemoryServer } from 'mongodb-memory-server';
import app from '../src/app';
import { User, Role } from '../src/models/User';
import { Event } from '../src/models/Event';
import { Invitee } from '../src/models/Invitee';
import { generateAccessToken } from '../src/utils/token';

// A registration sheet with "Club Name" beside "Name", and trailing rows that hold only a serial number
const request = supertest(app);
jest.setTimeout(60_000);

describe('importing a sheet with another "... Name" column', () => {
  let mongo: MongoMemoryServer; let org: any, auth: { Authorization: string };
  const H = ['Sl No.', 'Name', 'Club Name', 'Email', 'Mobile', 'No of Guests'];
  const sheet = (rows: string[][]) => { const wb = xlsx.utils.book_new(); xlsx.utils.book_append_sheet(wb, xlsx.utils.aoa_to_sheet(rows), 'I'); return xlsx.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer; };
  const upload = async (rows: string[][]) => {
    const event = await Event.create({ organizerId: org._id, title: 'E', description: 'd', categoryId: new mongoose.Types.ObjectId(), format: 'PHYSICAL', location: { type: 'Point', address: 'x', coordinates: [0, 0] } as any, schedule: { start: new Date(Date.now() + 3600e3), end: new Date(Date.now() + 7200e3) }, status: 'PUBLISHED' });
    const res = await request.post(`/api/v1/events/${event._id}/invitees/import`).set(auth).field('mode', 'APPEND').attach('file', sheet(rows), 'g.xlsx');
    return { res, event };
  };

  beforeAll(async () => {
    mongo = await MongoMemoryServer.create();
    await mongoose.connect(mongo.getUri());
    org = await User.create({ fullName: 'Org', email: 'org@name.test', role: Role.ORGANIZER, passwordHash: 'x', isActive: true });
    auth = { Authorization: `Bearer ${generateAccessToken(String(org._id), org.role)}` };
  });
  afterAll(async () => { await mongoose.disconnect(); await mongo.stop(); });

  it('takes the guest name from Name and skips rows that hold no guest', async () => {
    const { res, event } = await upload([H, ['1', 'Pia Roy', 'River Club', 'pia@name.test', '9876543210', '2'], ['2', 'Dev Sen', '', 'dev@name.test', '9876543211', '1'], ['3', '', '', '', '', '']]);
    expect(res.status).toBe(200);
    expect([res.body.data.totalRows, res.body.data.imported, res.body.data.rejected]).toEqual([2, 2, 0]);
    const names = (await Invitee.find({ eventId: event._id }).sort({ email: 1 })).map((g) => g.name);
    expect(names).toEqual(['Dev Sen', 'Pia Roy']);
  });
  it('refuses a sheet whose rows hold only serial numbers', async () => {
    const { res } = await upload([H, ['1', '', '', '', '', ''], ['2', '', '', '', '', '']]);
    expect(res.status).toBe(400);
  });
});
