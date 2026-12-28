import mongoose from 'mongoose';
import supertest from 'supertest';
import xlsx from 'xlsx';
import { MongoMemoryServer } from 'mongodb-memory-server';
import app from '../src/app';
import { User, Role } from '../src/models/User';
import { Event } from '../src/models/Event';
import { Invitee } from '../src/models/Invitee';
import { Session } from '../src/models/Session';
import { generateAccessToken } from '../src/utils/token';

// Print only sends nothing, so a guest's email and mobile are optional there. Every other type still needs one of the two.
const request = supertest(app);
jest.setTimeout(60_000);

describe('guests with no email or mobile', () => {
  let mongo: MongoMemoryServer; let org: any, auth: { Authorization: string };
  const FULL = ['Name', 'Email', 'Mobile', 'No of Guests'];
  const NAMES = ['Name', 'No of Guests'];
  const sheet = (rows: string[][]) => { const wb = xlsx.utils.book_new(); xlsx.utils.book_append_sheet(wb, xlsx.utils.aoa_to_sheet(rows), 'I'); return xlsx.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer; };
  const makeEvent = (invitationType?: string, extra: object = {}) => Event.create({ organizerId: org._id, title: 'E', description: 'd', categoryId: new mongoose.Types.ObjectId(), format: 'PHYSICAL', location: { type: 'Point', address: 'x', coordinates: [0, 0] } as any, schedule: { start: new Date(Date.now() + 3600e3), end: new Date(Date.now() + 7200e3) }, status: 'PUBLISHED', ...(invitationType ? { invitationType } : {}), ...extra } as any);
  const upload = (event: any, rows: string[][], fields: Record<string, string> = {}) => {
    const req = request.post(`/api/v1/events/${event._id}/invitees/import`).set(auth);
    for (const [k, v] of Object.entries({ mode: 'APPEND', ...fields })) req.field(k, v);
    return req.attach('file', sheet(rows), 'g.xlsx');
  };
  const add = (event: any, body: object) => request.post(`/api/v1/events/${event._id}/invitees`).set(auth).send(body);
  const count = (event: any) => Invitee.countDocuments({ eventId: event._id });

  beforeAll(async () => {
    mongo = await MongoMemoryServer.create();
    await mongoose.connect(mongo.getUri());
    await Invitee.init();
    org = await User.create({ fullName: 'Org', email: 'org@print.test', role: Role.ORGANIZER, passwordHash: 'x', isActive: true });
    auth = { Authorization: `Bearer ${generateAccessToken(String(org._id), org.role)}` };
  });
  afterAll(async () => { await mongoose.disconnect(); await mongo.stop(); });

  it.each([undefined, 'DIGITAL', 'BOTH'])('still needs an email or mobile when the type is %s', async (type) => {
    const event = await makeEvent(type);
    const res = await upload(event, [FULL, ['Asha Rao', '', '', '1'], ['Dev Sen', 'dev@x.test', '', '1']]);
    expect([res.body.data.imported, res.body.data.rejected, res.body.data.errors[0].error]).toEqual([1, 1, 'Email or mobile is required']);
    const one = await add(event, { name: 'Asha Rao', guestCount: 1 });
    expect([one.status, one.body.message]).toEqual([400, 'Either email or mobile must be provided']);
  });

  it('takes names alone on a print-only event, with empty contact columns or none at all', async () => {
    const a = await makeEvent('PRINT');
    expect((await upload(a, [FULL, ['Asha Rao', '', '', '2'], ['Dev Sen', 'dev@x.test', '', '1']])).body.data).toMatchObject({ imported: 2, rejected: 0 });
    const b = await makeEvent('PRINT');
    expect((await upload(b, [NAMES, ['Asha Rao', '2'], ['Dev Sen', '1']])).body.data).toMatchObject({ imported: 2, rejected: 0 });
    const one = await add(b, { name: 'Pia Roy', guestCount: 1 });
    expect(one.status).toBe(201);
    // a wrong address is still refused: optional does not mean unchecked
    expect((await upload(b, [FULL, ['Bad Mail', 'nope', '', '1']])).body.data).toMatchObject({ imported: 0, rejected: 1 });
  });

  it.each(['APPEND', 'REPLACE'])('does not add the same people twice when the sheet is uploaded again (%s)', async (mode) => {
    const event = await makeEvent('PRINT');
    const rows = [NAMES, ['Asha Rao', '1'], ['Asha Rao', '3'], ['dev  sen', '1']];
    expect((await upload(event, rows)).body.data).toMatchObject({ imported: 3, rejected: 0 });
    const before = (await Invitee.find({ eventId: event._id }).sort({ _id: 1 })).map((g) => [String(g._id), g.name, g.guestCount]);
    expect((await upload(event, [NAMES, ['Dev Sen', '1'], ['Asha Rao', '3'], ['Asha Rao', '1']], { mode })).body.data).toMatchObject({ imported: 0, updated: 3, archived: 0 });
    // each of the two people who share a name kept their own record and number of guests
    expect((await Invitee.find({ eventId: event._id }).sort({ _id: 1 })).map((g) => [String(g._id), g.name, g.guestCount])).toEqual(before);
  });

  it('keeps guests whose cards were downloaded single after a Replace', async () => {
    const event = await makeEvent('PRINT');
    await upload(event, [NAMES, ['Asha Rao', '1'], ['Dev Sen', '1']]);
    await Invitee.updateMany({ eventId: event._id }, { $set: { cardDownloadedAt: new Date(), qrTokenHash: 'h' } });
    await upload(event, [NAMES, ['Asha Rao', '1'], ['New Guest', '1']], { mode: 'REPLACE' });
    expect((await Invitee.find({ eventId: event._id })).map((g) => g.name).sort()).toEqual(['Asha Rao', 'Dev Sen', 'New Guest']);
  });

  it('tells people with one name apart by the detail on their card', async () => {
    const event = await makeEvent('PRINT', { cardInfo: { primary: 'COMPANY_NAME' } });
    const H = ['Name', 'Company Name', 'No of Guests'];
    await upload(event, [H, ['Asha Rao', 'Acme', '1']]);
    expect((await upload(event, [H, ['Asha Rao', 'Zenith', '1']])).body.data).toMatchObject({ imported: 1, updated: 0 });
    expect(await count(event)).toBe(2);
  });

  it('fills in a contact added to the sheet later', async () => {
    const event = await makeEvent('PRINT');
    await upload(event, [NAMES, ['Asha Rao', '1']]);
    expect((await upload(event, [FULL, ['Asha Rao', 'asha@x.test', '9876543210', '1']])).body.data).toMatchObject({ imported: 0, updated: 1 });
    expect(await Invitee.findOne({ eventId: event._id })).toMatchObject({ email: 'asha@x.test', mobile: '9876543210' });
  });

  it('puts one person in two sessions once, by sheet and by hand', async () => {
    const event = await makeEvent('PRINT');
    const [s1, s2] = await Promise.all(['One', 'Two'].map((name) => Session.create({ eventId: event._id, name, schedule: event.schedule, capacity: 10 } as any)));
    await upload(event, [NAMES, ['Asha Rao', '1']], { sessionId: String(s1._id) });
    await upload(event, [NAMES, ['Asha Rao', '1']], { sessionId: String(s2._id) });
    expect(await count(event)).toBe(1);
    expect((await Invitee.findOne({ eventId: event._id }))!.sessionAccess.filter((a) => a.allowed)).toHaveLength(2);
    expect((await add(event, { name: 'Dev Sen', guestCount: 1, sessionAccess: [{ sessionId: String(s1._id) }] })).status).toBe(201);
    expect((await add(event, { name: 'dev sen', guestCount: 1, sessionAccess: [{ sessionId: String(s2._id) }] })).status).toBe(201);
    expect((await add(event, { name: 'Dev Sen', guestCount: 1, sessionAccess: [{ sessionId: String(s2._id) }] })).status).toBe(409);
    expect(await count(event)).toBe(2);
  });

  it('will not turn into an event that sends while a guest cannot be reached', async () => {
    const event = await makeEvent('PRINT');
    await add(event, { name: 'Asha Rao', guestCount: 1 });
    const change = (invitationType: string) => request.patch(`/api/v1/events/${event._id}`).set(auth).send({ invitationType });
    const res = await change('BOTH');
    expect([res.status, res.body.code]).toEqual([409, 'GUESTS_WITHOUT_CONTACT']);
    expect(res.body.message).toMatch(/^1 guest has no email or mobile/);
    expect((await change('PRINT')).status).toBe(200);
    const guest = await Invitee.findOne({ eventId: event._id });
    await request.patch(`/api/v1/invitees/${guest!._id}`).set(auth).send({ email: 'asha@x.test' }).expect(200);
    expect((await change('BOTH')).status).toBe(200);
  });
});
