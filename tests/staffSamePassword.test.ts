/**
 * One person added as a system user by two organizers: sign-in tells the accounts apart only by the password. A shared password is
 * refused when the account is added or changed, and a removed (inactive) account never makes sign-in ambiguous. Mail is mocked.
 */
import request from 'supertest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import app from '../src/app';
import { User, Role } from '../src/models/User';
import { generateAccessToken } from '../src/utils/token';
import { hashPassword } from '../src/utils/password';

jest.mock('../src/utils/email.provider', () => ({ sendEmail: jest.fn().mockResolvedValue(true) }));
jest.setTimeout(90000);

let mongo: MongoMemoryServer; let orgA: any; let orgB: any; let admin: any;
const auth = (u: any) => ({ Authorization: `Bearer ${generateAccessToken(String(u._id), u.role)}` });
const addStaff = (who: any, body: Record<string, unknown>) => request(app).post('/api/users').set(auth(who)).send({ role: 'SYSTEM_USER', fullName: 'Sayan', email: 'sayan@x.com', ...body });
const login = (body: Record<string, unknown>) => request(app).post('/api/auth/login').send(body);
beforeAll(async () => { mongo = await MongoMemoryServer.create(); await mongoose.connect(mongo.getUri()); });
afterAll(async () => { await mongoose.disconnect(); await mongo.stop(); });
beforeEach(async () => {
  await User.deleteMany({});
  orgA = await User.create({ fullName: 'Org A', email: 'a@x.com', role: Role.ORGANIZER, isActive: true, isEmailVerified: true });
  orgB = await User.create({ fullName: 'Org B', email: 'b@x.com', role: Role.ORGANIZER, isActive: true, isEmailVerified: true });
  admin = await User.create({ fullName: 'Admin', email: 'admin@x.com', role: Role.ADMIN, isActive: true });
});

describe('a system user shared by two organizers', () => {
  it('the second organizer cannot give the same password; a different one works and both sign in', async () => {
    expect((await addStaff(orgA, { password: 'sayan123' })).status).toBe(201);
    const same = await addStaff(orgB, { password: 'sayan123' });
    expect(same.status).toBe(409);
    expect(same.body.message).toMatch(/different password/);
    expect((await addStaff(orgB, { password: 'sayan456' })).status).toBe(201);
    expect((await login({ email: 'sayan@x.com', password: 'sayan123', role: 'SYSTEM_USER' })).status).toBe(200);
    expect((await login({ email: 'sayan@x.com', password: 'sayan456', role: 'SYSTEM_USER' })).status).toBe(200);
  });

  it('changing a password to the one the other account has is refused', async () => {
    await addStaff(orgA, { password: 'sayan123' });
    const b = (await addStaff(orgB, { password: 'sayan456' })).body.data;
    const res = await request(app).patch(`/api/users/${b._id}`).set(auth(orgB)).send({ password: 'sayan123' });
    expect(res.status).toBe(409);
  });

  it('after one of two same-password accounts is removed, the other signs in (it used to stay blocked)', async () => {
    // two accounts already in the database with the same password (made before this rule)
    const pw = await hashPassword('sayan123');
    const a = await User.create({ fullName: 'Sayan', email: 'sayan@x.com', passwordHash: pw, role: Role.SYSTEM_USER, isActive: true, createdBy: orgA._id });
    const b = await User.create({ fullName: 'Sayan', email: 'sayan@x.com', passwordHash: pw, role: Role.SYSTEM_USER, isActive: true, createdBy: orgB._id });
    const blocked = await login({ email: 'sayan@x.com', password: 'sayan123', role: 'SYSTEM_USER' });
    expect(blocked.status).toBe(401);
    expect(blocked.body.message).toMatch(/more than one organizer/);
    expect((await request(app).delete(`/api/users/${b._id}`).set(auth(admin))).status).toBeLessThan(300);
    const ok = await login({ email: 'sayan@x.com', password: 'sayan123', role: 'SYSTEM_USER' });
    expect(ok.status).toBe(200);
    expect(String(ok.body.data.user._id)).toBe(String(a._id));
  });

  it('a removed account alone still cannot sign in', async () => {
    await User.create({ fullName: 'Sayan', email: 'sayan@x.com', passwordHash: await hashPassword('sayan123'), role: Role.SYSTEM_USER, isActive: false, createdBy: orgA._id });
    expect((await login({ email: 'sayan@x.com', password: 'sayan123', role: 'SYSTEM_USER' })).status).toBe(401);
  });
});
