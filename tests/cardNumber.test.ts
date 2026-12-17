import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { CardNumber } from '../src/models/CardNumber';
import { cardNumberFor } from '../src/services/cardNumber.service';

jest.setTimeout(60_000);
let mongo: MongoMemoryServer;
beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
  await CardNumber.init();
});
afterAll(async () => { await mongoose.disconnect(); await mongo.stop(); });

const eventId = () => new mongoose.Types.ObjectId();

it('gives a pass one number in the E00001 to E99999 form and keeps it', async () => {
  const event = eventId();
  const first = await cardNumberFor(event, 'pass-a');
  expect(first).toMatch(/^E\d{5}$/);
  expect(await cardNumberFor(event, 'pass-a')).toBe(first);
  expect(await Promise.all([1, 2, 3].map(() => cardNumberFor(event, 'pass-b')))).toEqual(Array(3).fill(await cardNumberFor(event, 'pass-b')));
});

it('never gives two passes of an event the same number, while another event may use it', async () => {
  const event = eventId();
  const picks = [7, 7, 7, 99999];
  const pick = () => picks.shift()!;
  expect(await cardNumberFor(event, 'one', pick)).toBe('E00007');
  expect(await cardNumberFor(event, 'two', () => picks.shift()!)).toBe('E99999');
  expect(await cardNumberFor(eventId(), 'three', () => 7)).toBe('E00007');
});
