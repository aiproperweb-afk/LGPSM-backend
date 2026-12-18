import fs from 'fs';
import sharp from 'sharp';
import QRCode from 'qrcode';
import { invitationCardService } from '../src/services/invitationCard.service';
import { renderRotaryCard, rotaryDates, ROTARY_SAMPLE } from '../src/services/cardTemplates/rotaryCard';

jest.setTimeout(60_000);
const words = (start: string, end?: string) => rotaryDates(start, end).map((p) => p.text).join('');

it('writes the dates the way the design does', () => {
  expect(words(ROTARY_SAMPLE.startIso, ROTARY_SAMPLE.endIso)).toBe('8TH, 9TH, 10TH JAN 2027');
  expect(words('2027-01-01T05:00:00Z')).toBe('1ST JAN 2027');
  expect(words('2027-01-11T05:00:00Z', '2027-01-15T05:00:00Z')).toBe('11TH – 15TH JAN 2027');
  expect(words('2026-12-30T05:00:00Z', '2027-01-02T05:00:00Z')).toBe('30TH DEC 2026 – 2ND JAN 2027');
  expect(rotaryDates(undefined)).toEqual([]);
});

it('draws a 9 x 14 cm card with the guest, the QR code and the number, and closes nothing when they are off', async () => {
  const qr = await QRCode.toBuffer('sample-pass', { errorCorrectionLevel: 'H', margin: 4, width: 480 });
  const card = await renderRotaryCard({ ...ROTARY_SAMPLE, qr });
  expect(await sharp(card).metadata()).toMatchObject({ width: 1064, height: 1653 });
  if (process.env.CARD_SAMPLE) fs.writeFileSync(process.env.CARD_SAMPLE, card);
  const long = await invitationCardService.generateInvitationCardPNG({
    invitee: { id: '1', name: 'Dr. Anirban Bandyopadhyay Chattopadhyay', companyName: '' },
    event: { title: 'The Annual Rotary District Conference of Shantiniketan and Birbhum 2027', startIso: ROTARY_SAMPLE.startIso, venue: 'Shyambati, Near Visva-Bharati University Campus, Shantiniketan, Birbhum, West Bengal' },
    sessions: [], cardDesign: 'ROTARY_MUKTODHARA', cardDisplay: { qr: false }
  } as never);
  expect((await sharp(long).metadata()).height).toBe(1653);
  if (process.env.CARD_SAMPLE) fs.writeFileSync(process.env.CARD_SAMPLE.replace('.png', '-long.png'), long);
});
