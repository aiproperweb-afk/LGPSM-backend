import mongoose from 'mongoose';
import supertest from 'supertest';
import { MongoMemoryServer } from 'mongodb-memory-server';
import app from '../src/app';
import { User, Role } from '../src/models/User';
import { generateAccessToken } from '../src/utils/token';

// A person is the system user of one organizer at a time.
const request = supertest(app);
jest.setTimeout(60_000);

describe('a system user another organizer already has', () => {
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

  it('cannot be added, whatever the password; the first account keeps working', async () => {
    expect((await request.post('/api/users').set(first).send(person('SamePass123!'))).status).toBe(201);
    for (const password of ['SamePass123!', 'OtherPass456!']) {
      const res = await request.post('/api/users').set(second).send(person(password));
      expect(res.status).toBe(409);
      expect(res.body.message).toMatch(/already a system user of another organizer/);
    }
    expect((await request.post('/api/auth/login').send({ email: 'door@shared.test', password: 'SamePass123!' })).status).toBe(200);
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
