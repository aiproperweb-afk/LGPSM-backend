import request from 'supertest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import app from '../src/app';
import { User, Role } from '../src/models/User';
import { generateAccessToken } from '../src/utils/token';

const auth = (u: any) => ({ Authorization: `Bearer ${generateAccessToken(String(u._id), u.role)}` });
const FIRST = 'Str0ng!Passw0rd';

describe('the password set for a system user can be looked up until they choose their own', () => {
  let mongo: MongoMemoryServer;
  beforeAll(async () => { mongo = await MongoMemoryServer.create(); await mongoose.connect(mongo.getUri()); });
  afterAll(async () => { await mongoose.disconnect(); await mongo.stop(); });
  beforeEach(() => User.deleteMany({}));
  const mk = (name: string, role: Role) => User.create({ fullName: name, email: `${name}@x.com`, role, isActive: true });
  const look = (actor: any, id: string) => request(app).get(`/api/users/${id}/temporary-password`).set(auth(actor));

  it('is shown to the owner and an admin, to nobody else, and never in lists or stored as typed', async () => {
    const admin = await mk('admin', Role.ADMIN); const a = await mk('orga', Role.ORGANIZER); const b = await mk('orgb', Role.ORGANIZER);
    const made = await request(app).post('/api/users/').set(auth(a)).send({ fullName: 'Staff', email: 's@x.com', password: FIRST, role: 'SYSTEM_USER' });
    expect(made.status).toBeLessThan(300);
    expect(made.body.data.tempPasswordCipher).toBeUndefined();
    const id = made.body.data._id;

    expect((await look(a, id)).body.data.password).toBe(FIRST);
    expect((await look(admin, id)).body.data.password).toBe(FIRST);
    expect((await look(b, id)).status).toBeGreaterThanOrEqual(400);
    const staff = await User.findById(id);
    expect((await look(staff, id)).status).toBe(403);

    const list = await request(app).get('/api/users?role=SYSTEM_USER').set(auth(a));
    const one = await request(app).get(`/api/users/${id}`).set(auth(a));
    expect(JSON.stringify([list.body, one.body])).not.toContain('tempPasswordCipher');
    const raw: any = await User.collection.findOne({ _id: staff!._id });
    expect(raw.tempPasswordCipher).toBeTruthy();
    expect(raw.tempPasswordCipher).not.toContain(FIRST);
  });

  it('is removed once the user changes it', async () => {
    const a = await mk('orga', Role.ORGANIZER);
    const made = await request(app).post('/api/users/').set(auth(a)).send({ fullName: 'Staff', email: 's@x.com', password: FIRST, role: 'SYSTEM_USER' });
    const id = made.body.data._id;
    const staff = await User.findById(id);
    const changed = await request(app).patch('/api/users/me/password').set(auth(staff)).send({ currentPassword: FIRST, newPassword: 'An0ther!Passw0rd' });
    expect(changed.status).toBe(200);
    expect((await look(a, id)).body.data.password).toBeNull();
  });
});
