import mongoose from 'mongoose';
import supertest from 'supertest';
import { MongoMemoryServer } from 'mongodb-memory-server';
import app from '../src/app';
import { User, Role } from '../src/models/User';
import { generateAccessToken } from '../src/utils/token';

// One person may be a system user for two organizers; the second organizer is told, and a shared password is explained at sign-in.
const request = supertest(app);
jest.setTimeout(60_000);

describe('a system user two organizers have added', () => {
  let mongo: MongoMemoryServer; let first: { Authorization: string }, second: { Authorization: string };
  const person = (password: string) => ({ fullName: 'Door Person', email: 'door@shared.test', password, role: 'SYSTEM_USER' });

  beforeAll(async () => {
    mongo = await MongoMemoryServer.create();
    await mongoose.connect(mongo.getUri());
    const make = async (email: string) => {
      const org: any = await User.create({ fullName: 'Org', email, role: Role.ORGANIZER, passwordHash: 'x', isActive: true });
      return { Authorization: `Bearer ${generateAccessToken(String(org._id), org.role)}` };
    };
    first = await make('a@shared.test'); second = await make('b@shared.test');
  });
  afterAll(async () => { await mongoose.disconnect(); await mongo.stop(); });

  it('warns the second organizer, and explains a sign-in that matches both accounts', async () => {
    const one = await request.post('/api/users').set(first).send(person('SamePass123!'));
    expect(one.status).toBe(201);
    expect(one.body.notice).toBeUndefined();

    const two = await request.post('/api/users').set(second).send(person('SamePass123!'));
    expect(two.status).toBe(201);
    expect(two.body.notice).toMatch(/already a system user added by another organizer/);

    const both = await request.post('/api/auth/login').send({ email: 'door@shared.test', password: 'SamePass123!' });
    expect(both.status).toBe(401);
    expect(both.body.message).toMatch(/more than one organizer/);

    const wrong = await request.post('/api/auth/login').send({ email: 'door@shared.test', password: 'NotIt12345!' });
    expect(wrong.body.message).toBe('Invalid credentials or inactive account');
  });
});

describe('the public pricing section', () => {
  let mongo: MongoMemoryServer;
  beforeAll(async () => { mongo = await MongoMemoryServer.create(); await mongoose.connect(mongo.getUri()); });
  afterAll(async () => { await mongoose.disconnect(); await mongo.stop(); });

  it('gives the platform prices and GST without a sign-in, and nothing else', async () => {
    const res = await request.get('/api/v1/settings/public-pricing');
    expect(res.status).toBe(200);
    expect(Object.keys(res.body.data).sort()).toEqual(['channelRates', 'currency', 'gstPercent']);
    expect((await request.get('/api/v1/settings/pricing')).status).toBe(401);
  });
});
