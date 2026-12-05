// What is done to one session's list stays in that session. A person in several sessions is one record, and removing them from one list
// never removes them from another.
import request from 'supertest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import * as xlsx from 'xlsx';
import app from '../src/app';
import { User, Role } from '../src/models/User';
import { Category } from '../src/models/Category';
import { Event } from '../src/models/Event';
import { Invitee } from '../src/models/Invitee';
import { InviteeSet } from '../src/models/InviteeSet';
import { Invitation, DeliveryChannel, InvitationDeliveryStatus } from '../src/models/Invitation';
import { Session } from '../src/models/Session';
import { generateAccessToken } from '../src/utils/token';
import { inviteeAllowedInSession } from '../src/utils/sessionAccess';
import { withGuests } from './helpers/withGuests';

jest.setTimeout(60000);
const day = 864e5;
const auth = (u: any) => ({ Authorization: `Bearer ${generateAccessToken(String(u._id), u.role)}` });
let mongo: MongoMemoryServer; let org: any; let ev: any; let drinks: string; let meal: string;

beforeAll(async () => { mongo = await MongoMemoryServer.create(); await mongoose.connect(mongo.getUri()); });
afterAll(async () => { await mongoose.disconnect(); await mongo.stop(); });
beforeEach(async () => {
  await Promise.all([User.deleteMany({}), Category.deleteMany({}), Event.deleteMany({}), Session.deleteMany({}), InviteeSet.deleteMany({}), Invitation.deleteMany({}), Invitee.deleteMany({}).setOptions({ includeArchived: true } as any)]);
  org = await User.create({ fullName: 'Org', email: 'o@x.com', role: Role.ORGANIZER, isActive: true });
  const cat = await Category.create({ name: 'Corporate', isActive: true });
  ev = await Event.create({ organizerId: org._id, title: 'Summit', description: 'd', categoryId: cat._id, format: 'PHYSICAL', status: 'PUBLISHED', contactNumber: '9007000891', location: { address: 'Kolkata' }, schedule: { start: new Date(Date.now() + day), end: new Date(Date.now() + 3 * day) } });
  drinks = await newSession('Cold Drinks');
  meal = await newSession('Meal');
});

async function newSession(name: string) {
  const res = await request(app).post(`/api/v1/events/${ev._id}/sessions`).set(auth(org)).send({ name, schedule: { start: new Date(Date.now() + day + 3600e3), end: new Date(Date.now() + day + 7200e3) } });
  return res.body.data._id as string;
}
const GUESTS: Record<string, string[]> = { A: ['Asha', 'a@x.com', '9876500001'], B: ['Bina', 'b@x.com', '9876500002'], C: ['Chirag', 'c@x.com', '9876500003'] };
const sheet = (who: string) => { const wb = xlsx.utils.book_new(); xlsx.utils.book_append_sheet(wb, xlsx.utils.aoa_to_sheet(withGuests([['Name', 'Email', 'Mobile'], ...[...who].map((k) => GUESTS[k])])), 'Invitees'); return xlsx.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer; };
const upload = (sessionId: string, who: string, mode = 'APPEND') => request(app).post(`/api/v1/events/${ev._id}/invitees/import`).set(auth(org)).field('mode', mode).field('sessionId', sessionId).attach('file', sheet(who), 'list.xlsx');
const lists = async () => (await request(app).get(`/api/v1/events/${ev._id}/invitees/sets`).set(auth(org))).body.data;
const listOf = async (sessionId: string) => (await lists()).sets.find((s: any) => s.sessionId === sessionId);
const remove = (setId: string) => request(app).delete(`/api/v1/events/${ev._id}/invitees/sets/${setId}`).set(auth(org));
const rename = (setId: string, name: string) => request(app).patch(`/api/v1/events/${ev._id}/invitees/sets/${setId}`).set(auth(org)).send({ name });
const inSession = async (sessionId: string) => {
  const session: any = await Session.findById(sessionId);
  return (await Invitee.find({ eventId: ev._id })).filter((g) => inviteeAllowedInSession(g as any, session)).map((g) => g.name).sort().join(',');
};

describe('one session\'s list does not touch another session', () => {
  it('lists everyone in a session\'s file, also people another session already had', async () => {
    await upload(drinks, 'ABC');
    const second = await upload(meal, 'AB');
    expect(second.body.data).toMatchObject({ imported: 0, updated: 2 });
    const { sets, sessionLists, totalGuests } = await lists();
    expect(totalGuests).toBe(3);
    expect(sets.map((s: any) => [s.sessionId === meal ? 'meal' : 'drinks', s.total]).sort()).toEqual([['drinks', 3], ['meal', 2]]);
    expect(sessionLists).toEqual([]);
    const members = await request(app).get(`/api/v1/events/${ev._id}/invitees/sets/${(await listOf(meal)).id}/members`).set(auth(org));
    expect(members.body.data.members.map((m: any) => m.name)).toEqual(['Asha', 'Bina']);
    const filtered = await request(app).get(`/api/v1/events/${ev._id}/invitees?inviteeSet=${(await listOf(meal)).id}`).set(auth(org));
    expect(filtered.body.data.length).toBe(2);
  });

  it('uploading the same file to a session again makes no second list', async () => {
    await upload(drinks, 'AB');
    await upload(meal, 'AB');
    await upload(meal, 'AB');
    expect((await lists()).sets.length).toBe(2);
  });

  it('deleting the first session\'s list leaves the second session\'s guests as they were', async () => {
    await upload(drinks, 'ABC');
    await upload(meal, 'AB');
    const done = await remove((await listOf(drinks)).id);
    expect(done.status).toBe(200);
    expect(done.body.data).toMatchObject({ guestsRemoved: 1, guestsKept: 2 });
    expect(await inSession(meal)).toBe('Asha,Bina');
    expect(await inSession(drinks)).toBe('');
    expect((await listOf(meal)).total).toBe(2);
    expect((await lists()).sets.length).toBe(1);
  });

  it('deleting the second session\'s list leaves the first session\'s guests as they were', async () => {
    await upload(drinks, 'ABC');
    await upload(meal, 'AB');
    const done = await remove((await listOf(meal)).id);
    expect(done.body.data).toMatchObject({ guestsRemoved: 0, guestsKept: 2 });
    expect(await inSession(drinks)).toBe('Asha,Bina,Chirag');
    expect(await inSession(meal)).toBe('');
    expect((await listOf(drinks)).total).toBe(3);
  });

  it('gives a guest a list of their remaining session when the list holding them goes and no other list has them', async () => {
    await upload(drinks, 'A');
    const guest: any = await Invitee.findOne({ eventId: ev._id });
    await Invitee.updateOne({ _id: guest._id }, { $set: { sessionAccess: [{ sessionId: drinks, allowed: true }, { sessionId: meal, allowed: true }] } });
    await remove((await listOf(drinks)).id);
    expect(await inSession(meal)).toBe('Asha');
    expect((await listOf(meal)).total).toBe(1);
  });

  it('deletes and renames guests added by hand, and a session without a list of its own', async () => {
    await upload(drinks, 'A');
    await Invitee.create({ eventId: ev._id, name: 'By Hand', email: 'h@x.com', mobile: '9876500009', sessionAccess: [{ sessionId: drinks, allowed: true }, { sessionId: meal, allowed: true }] });
    expect((await lists()).sessionLists.map((s: any) => [s.id, s.deletable])).toEqual([[`session:${meal}`, true]]);
    expect((await remove(`session:${meal}`)).status).toBe(200);
    expect(await inSession(drinks)).toBe('Asha,By Hand');
    expect(await inSession(meal)).toBe('');
    expect((await rename('legacy', 'Walk-ins')).status).toBe(200);
    const named = (await lists()).sets.find((s: any) => s.name === 'Walk-ins');
    expect(named.total).toBe(1);
    expect((await remove(named.id)).status).toBe(200);
    expect(await inSession(drinks)).toBe('Asha');
  });
});

describe('a list whose guests were invited', () => {
  const sendTo = async (name: string) => {
    const guest: any = await Invitee.findOne({ eventId: ev._id, name });
    await Invitation.create({ eventId: ev._id, inviteeId: guest._id, organizerId: org._id, channel: DeliveryChannel.EMAIL, status: InvitationDeliveryStatus.SENT, sentAt: new Date(), tokenHash: `t-${guest._id}` });
  };

  it('can be renamed but not deleted until the event is over, also when it shares the invited guest', async () => {
    await upload(drinks, 'AB');
    await upload(meal, 'A');
    await sendTo('Asha');
    for (const session of [drinks, meal]) {
      const list = await listOf(session);
      expect(list).toMatchObject({ locked: true, deletable: false });
      const refused = await remove(list.id);
      expect(refused.status).toBe(409);
      expect(refused.body.message).toMatch(/after the event is over/);
      expect((await rename(list.id, `Renamed ${session}`)).status).toBe(200);
    }
  });

  it('can be deleted once the event is over: the invited guest is set aside with their history, the other session is untouched', async () => {
    await upload(drinks, 'AB');
    await upload(meal, 'B');
    await sendTo('Asha');
    await Event.updateOne({ _id: ev._id }, { $set: { schedule: { start: new Date(Date.now() - 3 * day), end: new Date(Date.now() - day) } } });
    const list = await listOf(drinks);
    expect(list.deletable).toBe(true);
    expect((await remove(list.id)).status).toBe(200);
    expect(await inSession(meal)).toBe('Bina');
    const aside: any = await Invitee.findOne({ eventId: ev._id, name: 'Asha', archivedAt: { $ne: null } });
    expect(aside).toBeTruthy();
    expect(await Invitation.countDocuments({ eventId: ev._id })).toBe(1);
  });
});
