// Select all, then Delete: many guests of one event are deleted in one request, by the same rules as deleting one guest.
import request from 'supertest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import app from '../src/app';
import { User, Role } from '../src/models/User';
import { Category } from '../src/models/Category';
import { Event } from '../src/models/Event';
import { Invitee, InvitationStatus } from '../src/models/Invitee';
import { generateAccessToken } from '../src/utils/token';

jest.setTimeout(60000);
const auth = (u: any) => ({ Authorization: `Bearer ${generateAccessToken(String(u._id), u.role)}` });
let mongo: MongoMemoryServer; let orgA: any; let orgB: any; let admin: any; let staff: any; let ev: any; let other: any;
const day = 864e5;
const everyone = (e: any = ev) => Invitee.find({ eventId: e._id }).setOptions({ includeArchived: true } as any).lean();
const guests = async (n: number, e: any = ev, from = 0) => Invitee.insertMany(Array.from({ length: n }, (_, i) => ({ eventId: e._id, name: `Guest ${from + i}`, email: `g${from + i}@x.com`, mobile: `98765${String(10000 + from + i)}`, guestCount: 1 })));
const bulk = (ids: any[], who: any = orgA, body: object = {}, e: any = ev) => request(app).post(`/api/v1/events/${e._id}/invitees/bulk-delete`).set(auth(who)).send({ inviteeIds: ids.map(String), ...body });

beforeAll(async () => { mongo = await MongoMemoryServer.create(); await mongoose.connect(mongo.getUri()); });
afterAll(async () => { await mongoose.disconnect(); await mongo.stop(); });
beforeEach(async () => {
  await Promise.all([User.deleteMany({}), Category.deleteMany({}), Event.deleteMany({}), Invitee.deleteMany({}).setOptions({ includeArchived: true } as any)]);
  orgA = await User.create({ fullName: 'Org A', email: 'a@x.com', role: Role.ORGANIZER, isActive: true });
  orgB = await User.create({ fullName: 'Org B', email: 'b@x.com', role: Role.ORGANIZER, isActive: true });
  admin = await User.create({ fullName: 'Admin', email: 'admin@x.com', role: Role.ADMIN, isActive: true });
  staff = await User.create({ fullName: 'Staff', email: 's@x.com', role: Role.SYSTEM_USER, isActive: true, createdBy: orgA._id });
  const cat = await Category.create({ name: 'Corporate', isActive: true });
  const make = (org: any) => Event.create({ organizerId: org._id, title: 'Summit', description: 'd', categoryId: cat._id, format: 'PHYSICAL', status: 'PUBLISHED', contactNumber: '9007000891', location: { address: 'Kolkata' }, schedule: { start: new Date(Date.now() + day), end: new Date(Date.now() + 3 * day) } });
  ev = await make(orgA);
  other = await make(orgA);
});

describe('deleting many guests at once', () => {
  it('deletes every guest asked for, and only those', async () => {
    const all = await guests(120);
    const keep = await guests(3, ev, 500);
    const res = await bulk(all.map((g) => g._id));
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ requested: 120, deleted: 120, setAside: 0, failed: [] });
    expect((await everyone()).map((g: any) => String(g._id)).sort()).toEqual(keep.map((g) => String(g._id)).sort());
  });

  it('counts a repeated id once', async () => {
    const [g] = await guests(1);
    const res = await bulk([g._id, g._id, g._id]);
    expect(res.body.data).toMatchObject({ requested: 1, deleted: 1, failed: [] });
  });

  it('sets aside a guest who was already invited, as deleting that guest alone does, and erases the rest', async () => {
    const [a, b, c] = await guests(3);
    await Invitee.updateOne({ _id: a._id }, { invitationStatus: InvitationStatus.SENT });
    const res = await bulk([a._id, b._id, c._id]);
    expect(res.body.data).toMatchObject({ deleted: 3, setAside: 1, failed: [] });
    const left: any[] = await everyone();
    expect(left.map((g) => String(g._id))).toEqual([String(a._id)]);
    expect(left[0].archivedAt).toBeTruthy();
  });

  it('reports a guest that is not on this event and still deletes the others', async () => {
    const mine = await guests(2);
    const [elsewhere] = await guests(1, other, 900);
    const res = await bulk([mine[0]._id, elsewhere._id, mine[1]._id, new mongoose.Types.ObjectId()]);
    expect(res.status).toBe(200);
    expect(res.body.data.deleted).toBe(2);
    expect(res.body.data.failed.map((f: any) => f.code)).toEqual(['INVITEE_NOT_FOUND', 'INVITEE_NOT_FOUND']);
    expect(await everyone(other)).toHaveLength(1);
  });

  it('is for the event\'s owner or an administrator, never another organizer or staff', async () => {
    const all = await guests(2);
    expect((await bulk(all.map((g) => g._id), orgB)).body.data.deleted).toBe(0);
    expect((await bulk(all.map((g) => g._id), staff)).status).toBe(403);
    expect((await request(app).post(`/api/v1/events/${ev._id}/invitees/bulk-delete`).send({ inviteeIds: [String(all[0]._id)] })).status).toBe(401);
    expect(await everyone()).toHaveLength(2);
    expect((await bulk(all.map((g) => g._id), admin)).body.data.deleted).toBe(2);
  });

  it('checks the request', async () => {
    expect((await bulk([])).status).toBe(400);
    expect((await bulk(['not-an-id'])).status).toBe(400);
    expect((await bulk(Array.from({ length: 1001 }, () => new mongoose.Types.ObjectId()))).status).toBe(400);
    const [g] = await guests(1);
    // a message to the guest needs its reason
    expect((await bulk([g._id], orgA, { notify: { email: true } })).status).toBe(400);
    expect(await everyone()).toHaveLength(1);
  });

  it('leaves an event that is over alone, as a single delete does', async () => {
    const all = await guests(2);
    await Event.updateOne({ _id: ev._id }, { status: 'CANCELLED' });
    const res = await bulk(all.map((g) => g._id));
    expect(res.body.data.deleted).toBe(0);
    expect(res.body.data.failed).toHaveLength(2);
    expect(await everyone()).toHaveLength(2);
  });
});
