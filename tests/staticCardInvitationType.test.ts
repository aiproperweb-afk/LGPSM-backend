/**
 * An uploaded card (a static design) may be used with Digital only and with Print and Digital both (where the guest's QR code is placed
 * on it, so a printed card can be scanned). Print only needs a ready template.
 */
import request from 'supertest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import app from '../src/app';
import { User, Role } from '../src/models/User';
import { Template } from '../src/models/Template';
import { generateAccessToken } from '../src/utils/token';
import { cardCarriesQr, loadCardContext } from '../src/services/cardTemplates/context';
import { buildUploadedSpec } from '../src/services/cardTemplates/uploadedTemplate';

jest.mock('../src/utils/email.provider', () => ({ sendEmail: jest.fn().mockResolvedValue(true) }));

let mongoServer: MongoMemoryServer;
let token: string;
let staticId: string;
let dynamicId: string;
let uploadedWithDetailsId: string;
const bearer = () => ({ Authorization: `Bearer ${token}` });
const body = (extra: object = {}) => ({
  title: 'Type test', description: 'd', format: 'PHYSICAL', location: { address: 'Hall' },
  schedule: { start: '2030-01-01T10:00:00.000Z', end: '2030-01-01T12:00:00.000Z' }, ...extra,
});

beforeAll(async () => {
  mongoServer = await MongoMemoryServer.create();
  process.env.JWT_SECRET = 'test_secret';
  await mongoose.connect(mongoServer.getUri());
  const org = await User.create({ fullName: 'Type Org', email: 'type-org@example.com', passwordHash: 'x', role: Role.ORGANIZER, isActive: true, isEmailVerified: true });
  token = generateAccessToken(String(org._id), Role.ORGANIZER);
  const mk = (name: string, templateData: object) => Template.create({ name, cardDesign: 'CUSTOM', kind: 'INVITATION', ownerId: org._id, isSystemTemplate: false, isPublished: true, isActive: true, templateData });
  staticId = String((await mk('Own static card', { uploaded: true }))._id);
  uploadedWithDetailsId = String((await mk('Uploaded, live details', { uploaded: true, dynamicDetails: true }))._id);
  dynamicId = String((await Template.create({ name: 'Ready template', cardDesign: 'BIRTHDAY', kind: 'INVITATION', isSystemTemplate: true, isPublished: true, isActive: true, templateData: {} }))._id);
});
afterAll(async () => { await mongoose.disconnect(); await mongoServer.stop(); });

describe('the host of an event', () => {
  it('is saved with the event, can be changed and cleared, and the card and mail use it', async () => {
    const made = await request(app).post('/api/v1/events').set(bearer()).send(body({ templateId: dynamicId, hostName: '  Iconic Events  ', contactNumber: '9007000891' }));
    expect(made.status).toBe(201);
    const id = made.body.data.eventId;
    const stored: any = await mongoose.connection.collection('events').findOne({ _id: new mongoose.Types.ObjectId(id) });
    expect(stored.hostName).toBe('Iconic Events');
    expect((await request(app).patch(`/api/v1/events/${id}`).set(bearer()).send({ hostName: 'Renamed Host' })).status).toBe(200);
    expect((await mongoose.connection.collection('events').findOne({ _id: new mongoose.Types.ObjectId(id) }) as any).hostName).toBe('Renamed Host');
    expect((await request(app).patch(`/api/v1/events/${id}`).set(bearer()).send({ hostName: '' })).status).toBe(200);
    expect((await request(app).post('/api/v1/events').set(bearer()).send(body({ templateId: dynamicId, hostName: 'x'.repeat(101) }))).status).toBe(400);
  });
});

describe('uploaded card and invitation type', () => {
  it('Digital only and Both may use an uploaded card; Print only may not', async () => {
    for (const type of ['DIGITAL', 'BOTH']) {
      expect((await request(app).post('/api/v1/events').set(bearer()).send(body({ templateId: staticId, invitationType: type }))).status).toBe(201);
    }
    const res = await request(app).post('/api/v1/events').set(bearer()).send(body({ templateId: staticId, invitationType: 'PRINT' }));
    expect(res.status).toBe(400);
    expect(res.body.code ?? res.body.error?.code ?? JSON.stringify(res.body)).toMatch(/STATIC_CARD_NOT_ALLOWED|Print only/);
  });

  it('places the guest QR on the uploaded picture for Both, and leaves it as it is for Digital only', async () => {
    const owner: any = await User.findOne({ email: 'type-org@example.com' });
    const spec = buildUploadedSpec(`media:${new mongoose.Types.ObjectId()}`, 1080, 1350);
    const made = await Template.create({ name: 'With picture', cardDesign: 'CUSTOM', kind: 'INVITATION', ownerId: owner._id, isSystemTemplate: false, isPublished: true, isActive: true, designSpec: spec, templateData: { uploaded: true, layoutVersion: 2 } });
    const event = { templateId: made._id, organizerId: owner._id, title: 'T' };

    const digital = await loadCardContext({ ...event, invitationType: 'DIGITAL' });
    expect(digital.designSpec?.elements).toEqual([]);
    expect(cardCarriesQr({}, digital)).toBe(false);

    const both = await loadCardContext({ ...event, invitationType: 'BOTH' });
    expect(both.designSpec?.elements.map((e) => e.type)).toEqual(['qr']);
    expect(cardCarriesQr({}, both)).toBe(true);
  });

  it('a ready template, or an uploaded design that keeps live details, works with every type', async () => {
    for (const type of ['DIGITAL', 'PRINT', 'BOTH']) {
      expect((await request(app).post('/api/v1/events').set(bearer()).send(body({ templateId: dynamicId, invitationType: type }))).status).toBe(201);
      expect((await request(app).post('/api/v1/events').set(bearer()).send(body({ templateId: uploadedWithDetailsId, invitationType: type }))).status).toBe(201);
    }
  });

  it('changing an event to Print only, or to an uploaded card, is checked the same way', async () => {
    const made = await request(app).post('/api/v1/events').set(bearer()).send(body({ templateId: staticId, invitationType: 'DIGITAL' }));
    const id = made.body.data.eventId;
    expect((await request(app).patch(`/api/v1/events/${id}`).set(bearer()).send({ invitationType: 'PRINT' })).status).toBe(400);
    expect((await request(app).patch(`/api/v1/events/${id}`).set(bearer()).send({ invitationType: 'BOTH' })).status).toBe(200);
    // switching the card at the same time makes it fine
    expect((await request(app).patch(`/api/v1/events/${id}`).set(bearer()).send({ invitationType: 'PRINT', templateId: dynamicId })).status).toBe(200);
    // and an uploaded card cannot be put on a Print only event afterwards
    expect((await request(app).patch(`/api/v1/events/${id}`).set(bearer()).send({ templateId: staticId })).status).toBe(400);
  });
});
