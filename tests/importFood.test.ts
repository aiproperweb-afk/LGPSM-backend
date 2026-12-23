import mongoose from 'mongoose';
import supertest from 'supertest';
import xlsx from 'xlsx';
import { MongoMemoryServer } from 'mongodb-memory-server';
import app from '../src/app';
import { User, Role } from '../src/models/User';
import { Event } from '../src/models/Event';
import { Template } from '../src/models/Template';
import { Invitee } from '../src/models/Invitee';
import { generateAccessToken } from '../src/utils/token';
import { parseFoodType } from '../src/utils/foodType';
import { cardGuestLines } from '../src/utils/cardInfo';

// The Rotary card prints each guest's food (green, red or white circle): its sheet carries a "Food" column
const request = supertest(app);
jest.setTimeout(60_000);

describe('the Food column of the Rotary card', () => {
  let mongo: MongoMemoryServer; let org: any, auth: { Authorization: string }, rotary: any, plain: any;
  const sheet = (rows: string[][]) => { const wb = xlsx.utils.book_new(); xlsx.utils.book_append_sheet(wb, xlsx.utils.aoa_to_sheet(rows), 'I'); return xlsx.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer; };
  const upload = async (templateId: any, rows: string[][]) => {
    const event = await Event.create({ organizerId: org._id, title: 'E', description: 'd', categoryId: new mongoose.Types.ObjectId(), templateId, format: 'PHYSICAL', location: { type: 'Point', address: 'x', coordinates: [0, 0] } as any, schedule: { start: new Date(Date.now() + 3600e3), end: new Date(Date.now() + 7200e3) }, status: 'PUBLISHED' });
    const res = await request.post(`/api/v1/events/${event._id}/invitees/import`).set(auth).field('mode', 'APPEND').attach('file', sheet(rows), 'g.xlsx');
    return { res, event };
  };
  const H = ['Name', 'Email', 'Mobile', 'No of Guests', 'Food'];

  beforeAll(async () => {
    mongo = await MongoMemoryServer.create();
    await mongoose.connect(mongo.getUri());
    org = await User.create({ fullName: 'Org', email: 'org@food.test', role: Role.ORGANIZER, passwordHash: 'x', isActive: true });
    auth = { Authorization: `Bearer ${generateAccessToken(String(org._id), org.role)}` };
    rotary = await Template.create({ name: 'Rotary', cardDesign: 'ROTARY_MUKTODHARA', isPublished: true });
    plain = await Template.create({ name: 'Plain', cardDesign: 'WEDDING', isPublished: true });
  });
  afterAll(async () => { await mongoose.disconnect(); await mongo.stop(); });

  it('reads Veg, Non-Veg and None however they are written', () => {
    expect(['Veg', 'vegetarian', 'GREEN'].map(parseFoodType)).toEqual(['VEG', 'VEG', 'VEG']);
    expect(['Non-Veg', 'non veg', 'Non Vegetarian', 'red'].map(parseFoodType)).toEqual(['NON_VEG', 'NON_VEG', 'NON_VEG', 'NON_VEG']);
    expect(['None', 'white', 'NA'].map(parseFoodType)).toEqual(['NONE', 'NONE', 'NONE']);
    expect([parseFoodType(''), parseFoodType('pizza')]).toEqual([null, null]);
  });

  it('keeps each guest\'s food and refuses a row that does not say', async () => {
    const { res, event } = await upload(rotary._id, [H, ['Pia Roy', 'pia@food.test', '9876543210', '1', 'Veg'], ['Dev Sen', 'dev@food.test', '9876543211', '1', 'Non-Veg'], ['Ana Das', 'ana@food.test', '9876543212', '1', 'None'], ['Bo Ray', 'bo@food.test', '9876543213', '1', ''], ['Cy Pal', 'cy@food.test', '9876543214', '1', 'pizza']]);
    expect(res.status).toBe(200);
    expect([res.body.data.imported, res.body.data.rejected]).toEqual([3, 2]);
    const food = Object.fromEntries((await Invitee.find({ eventId: event._id })).map((g) => [g.name, g.foodType]));
    expect(food).toEqual({ 'Pia Roy': 'VEG', 'Dev Sen': 'NON_VEG', 'Ana Das': 'NONE' });
    expect(cardGuestLines({ name: 'Pia Roy', foodType: 'VEG' }).food).toBe('VEG');
  });

  it('finds the column under another heading that means food', async () => {
    const { res, event } = await upload(rotary._id, [['Name', 'Email', 'Mobile', 'No of Guests', 'Food Preference'], ['Pia Roy', 'pia4@food.test', '9876543240', '1', 'Non Veg']]);
    expect(res.status).toBe(200);
    expect((await Invitee.findOne({ eventId: event._id }))?.foodType).toBe('NON_VEG');
  });

  it('needs the column on a Rotary event, and ignores it on any other', async () => {
    const missing = await upload(rotary._id, [['Name', 'Email', 'Mobile', 'No of Guests'], ['Pia Roy', 'pia2@food.test', '9876543220', '1']]);
    expect(missing.res.status).toBe(400);
    expect(missing.res.body.code ?? missing.res.body.error?.code ?? JSON.stringify(missing.res.body)).toContain('FOOD_COLUMN_MISSING');
    const other = await upload(plain._id, [H, ['Pia Roy', 'pia3@food.test', '9876543230', '1', 'Veg']]);
    expect(other.res.status).toBe(200);
    expect((await Invitee.findOne({ eventId: other.event._id }))?.foodType).toBeUndefined();
  });
});
