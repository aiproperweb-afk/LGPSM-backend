import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { withSharedLock } from '../src/utils/sharedLock';

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
let mongo: MongoMemoryServer;
beforeAll(async () => { mongo = await MongoMemoryServer.create(); await mongoose.connect(mongo.getUri()); });
afterAll(async () => { await mongoose.disconnect(); await mongo.stop(); });
const locks = () => mongoose.connection.collection('sharedlocks');

it('one holder at a time, whoever asks, and nothing is left behind', async () => {
  let inside = 0, most = 0, done = 0;
  await Promise.all(Array.from({ length: 8 }, () => withSharedLock('a', async () => { most = Math.max(most, ++inside); await wait(10); inside--; done++; })));
  expect([most, done]).toEqual([1, 8]);
  expect(await locks().countDocuments()).toBe(0);
});

it('different names do not wait for each other, and an error still releases', async () => {
  await withSharedLock('b', () => withSharedLock('c', async () => undefined));
  await expect(withSharedLock('b', async () => { throw new Error('x'); })).rejects.toThrow('x');
  expect(await withSharedLock('b', async () => 5)).toBe(5);
});

it('a holder that works past the lease keeps it; one whose server died loses it', async () => {
  const order: string[] = [];
  await Promise.all([
    withSharedLock('d', async () => { await wait(900); order.push('first'); }, 300),
    wait(50).then(() => withSharedLock('d', async () => { order.push('second'); }, 300))
  ]);
  expect(order).toEqual(['first', 'second']);
  await locks().insertOne({ _id: 'e' as any, owner: 'dead server', expiresAt: new Date(Date.now() + 400) });
  expect(await withSharedLock('e', async () => 'taken over', 300)).toBe('taken over');
});
