/** One mobile number belongs to one organizer account; system users may share numbers. Mail is mocked. */
import request from 'supertest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import app from '../src/app';
import { User, Role } from '../src/models/User';
import { generateAccessToken } from '../src/utils/token';

jest.mock('../src/utils/email.provider', () => ({ sendEmail: jest.fn().mockResolvedValue(true) }));
jest.setTimeout(60000);
let mongo: MongoMemoryServer;
beforeAll(async () => { mongo = await MongoMemoryServer.create(); await mongoose.connect(mongo.getUri()); });
afterAll(async () => { await mongoose.disconnect(); await mongo.stop(); });
beforeEach(async () => { await User.deleteMany({}); });
const signUp = (email: string, phone: string) => request(app).post('/api/auth/register').send({ fullName: 'Rima Sen', email, password: 'Password@123', phone });

it('a second organizer cannot sign up with a number a real organizer already holds', async () => {
  await User.create({ fullName: 'First Org', email: 'one@x.com', role: Role.ORGANIZER, isActive: true, isEmailVerified: true, phone: '919876543210' });
  const res = await signUp('two@x.com', '9876543210');
  expect(res.status).toBe(400);
  expect(res.body.code ?? res.body.error?.code).toBe('ORGANIZER_PHONE_IN_USE');
});

it('a sign-up still waiting for its code does not hold the number', async () => {
  expect((await signUp('one@x.com', '9876543210')).status).toBeLessThan(300);
  expect((await signUp('two@x.com', '9876543210')).status).toBeLessThan(300);
});

it('changing the profile number to another organizer\'s is refused; keeping your own is fine', async () => {
  const a: any = await User.create({ fullName: 'Org A', email: 'a@x.com', role: Role.ORGANIZER, isActive: true, isEmailVerified: true, phone: '919876543210' });
  const b: any = await User.create({ fullName: 'Org B', email: 'b@x.com', role: Role.ORGANIZER, isActive: true, isEmailVerified: true, phone: '919876500000' });
  const auth = { Authorization: `Bearer ${generateAccessToken(String(b._id), b.role)}` };
  const bad = await request(app).patch('/api/users/profile').set(auth).send({ phone: '9876543210' });
  expect(bad.status).toBe(400);
  expect((await request(app).patch('/api/users/profile').set(auth).send({ phone: '9876500000' })).status).toBeLessThan(300);
  void a;
});
