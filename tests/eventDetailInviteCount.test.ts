import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { Event, EventStatus } from '../src/models/Event';
import { Invitee } from '../src/models/Invitee';
import { User, Role } from '../src/models/User';
import { eventService } from '../src/services/event.service';

jest.setTimeout(60_000);
let mongo: MongoMemoryServer;
const HOUR = 3600e3;

beforeAll(async () => { mongo = await MongoMemoryServer.create(); await mongoose.connect(mongo.getUri()); });
afterAll(async () => { await mongoose.disconnect(); await mongo.stop(); });

// The detail page's status pill reads invitationsSent: without it a sent event showed "Invitation not sent"
test('event details carry the number of guests invited, like the events list', async () => {
  const org: any = await User.create({ fullName: 'Org', email: 'org.detail@x.com', role: Role.ORGANIZER, isActive: true });
  const ev: any = await Event.create({ organizerId: org._id, title: 'Gala', description: 'd', categoryId: new mongoose.Types.ObjectId(), format: 'PHYSICAL', status: EventStatus.PUBLISHED, schedule: { start: new Date(Date.now() + 24 * HOUR), end: new Date(Date.now() + 26 * HOUR) } } as any);
  const guest = (name: string, invitationStatus: string) => Invitee.create({ eventId: ev._id, name, email: `${name}@x.com`, invitationStatus, rsvpStatus: 'PENDING', sessionAccess: [] } as any);

  let details: any = await eventService.getEventDetails(String(ev._id), String(org._id), Role.ORGANIZER);
  expect(details.invitationsSent).toBe(0);

  await guest('asha', 'SENT');
  await guest('bina', 'FAILED');
  await guest('chirag', 'PENDING');
  details = await eventService.getEventDetails(String(ev._id), String(org._id), Role.ORGANIZER);
  expect(details.invitationsSent).toBe(2);
});
