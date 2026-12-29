import { alertService } from './alert.service';
import mongoose from 'mongoose';
import archiver from 'archiver';
import sharp from 'sharp';
import { PDFDocument } from 'pdf-lib';
import type { Response } from 'express';
import { Event } from '../models/Event';
import { Invitee } from '../models/Invitee';
import { Session } from '../models/Session';
import { CardDownloadPlan } from '../models/CardDownloadPlan';
import { Role } from '../models/User';
import { generateSecureToken, hashToken } from '../utils/invitation.util';
import { encryptToken } from '../utils/tokenCipher';
import { readAdmissionToken } from '../utils/credentialTokens';
import { invitationService, assertEventCanIssue } from './invitation.service';
import { credentialService } from './credential.service';

// The page takes the card's own shape and pixel size (never a fixed paper size, which would stretch it): 1 px = 72/256 pt, i.e. 256 dpi,
// so the QR code and text stay sharp for print.
const PT_PER_PX = 72 / 256;

/** The printed card: 9 cm wide by 14 cm high (in PDF points, 72 to the inch) */
export const PRINT_PAGE = { width: (90 / 25.4) * 72, height: (140 / 25.4) * 72 };

/** The card's outermost pixels on one side, stretched later into the margin the 9 × 14 shape leaves, so the background simply continues */
async function edgeStrip(image: Buffer, side: 'top' | 'bottom' | 'left' | 'right', width: number, height: number): Promise<Buffer> {
  const across = side === 'top' || side === 'bottom';
  const area = { left: side === 'right' ? width - 2 : 0, top: side === 'bottom' ? height - 2 : 0, width: across ? width : 2, height: across ? 2 : height };
  return sharp(image).extract(area).jpeg({ quality: 95, chromaSubsampling: '4:4:4' }).toBuffer();
}
const RENDER_AT_A_TIME = 3;

export const fail = (statusCode: number, message: string, code?: string) => Object.assign(new Error(message), { statusCode, code, message });
export type Actor = { userId: string; role: string };

export async function loadEvent(actor: Actor, eventId: string) {
  if (!mongoose.Types.ObjectId.isValid(eventId)) throw fail(400, 'Invalid event id');
  const event: any = actor.role === Role.ADMIN ? await Event.findById(eventId) : await Event.findOne({ _id: eventId, organizerId: actor.userId });
  if (!event) throw fail(404, 'Event not found or inaccessible');
  if (event.invitationType !== 'PRINT' && event.invitationType !== 'BOTH') {
    throw fail(409, 'This event is set to digital invitations only, so there are no printable cards to download.', 'NOT_A_PRINT_EVENT');
  }
  // printing issues a guest's entry pass like sending does, so a cancelled or finished event cannot do it either
  try { assertEventCanIssue(event); } catch (e: any) { throw fail(409, e?.message === 'EVENT_CANCELLED' ? 'This event is cancelled.' : 'This event is over, so cards can no longer be produced.', 'EVENT_CLOSED'); }
  return event;
}

/** Most guests one zip holds. The split is the system's: nobody chooses it, so a large selection can never become a flood of tiny zips. */
export const MAX_PER_ZIP = 100;
/** The limit in force: CARD_ZIP_MAX_GUESTS (1 to 100) lets a slow server use smaller zips, which are quicker to prepare one by one */
export function maxPerZip(): number {
  const n = Math.floor(Number(process.env.CARD_ZIP_MAX_GUESTS));
  return Number.isFinite(n) && n >= 1 ? Math.min(n, MAX_PER_ZIP) : MAX_PER_ZIP;
}
const PLAN_MINUTES = 60;

/**
 * How many guests go in each zip: as few zips as the 100 limit allows, filled evenly (1000 guests: 10 zips of 100; 150: two of 75;
 * 250: three of 84, 83 and 83), never a full zip followed by a small leftover.
 */
export function zipSizes(total: number): number[] {
  if (total <= 0) return [];
  const zips = Math.ceil(total / maxPerZip());
  const base = Math.floor(total / zips);
  const extra = total % zips;
  return Array.from({ length: zips }, (_, i) => base + (i < extra ? 1 : 0));
}

/**
 * The zip's name: "Event name_Session name.zip", or just "Event name.zip" when the cards are not for one particular session. A selection
 * that needs several zips numbers them ("Event name_Session name_1.zip", "_2" ...). The names are the person's own words, with only the
 * characters a file name cannot hold taken out.
 */
const fileSafe = (s: string) => String(s || '').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '').replace(/\s+/g, ' ').trim().slice(0, 80);
export function zipFileNames(eventTitle: string, sessionName: string | null, zips: number): string[] {
  const base = [fileSafe(eventTitle) || 'Event', sessionName ? fileSafe(sessionName) : ''].filter(Boolean).join('_');
  return Array.from({ length: zips }, (_, i) => `${base}${zips > 1 ? `_${i + 1}` : ''}.zip`);
}
const asciiName = (n: string) => n.normalize('NFKD').replace(/[^\x20-\x7e]/g, '').replace(/"/g, '') || 'cards.zip';

const safeName = (s: string) => String(s || 'guest').normalize('NFKD').replace(/[^\w\s-]/g, '').trim().replace(/\s+/g, '-').slice(0, 60) || 'guest';

/**
 * Writes ONE zip of printable PDFs (one per guest, in order) to `out`. A guest with no pass yet gets one (nothing is sent to them).
 * `onGuest` is called after each guest so a caller can show progress.
 */
/** The file kinds a card can be downloaded as. The first is the default (and what every download was before the choice existed). */
export const CARD_FORMATS = [
  { value: 'PRINT_PDF', label: 'Print PDF (High Resolution)', ext: 'pdf' },
  { value: 'WEB_PDF', label: 'PDF (Smaller file)', ext: 'pdf' },
  { value: 'PNG', label: 'PNG image (High Resolution)', ext: 'png' },
  { value: 'JPG', label: 'JPG image (Smaller file)', ext: 'jpg' },
] as const;
export type CardFormat = (typeof CARD_FORMATS)[number]['value'];
export const isCardFormat = (v: unknown): v is CardFormat => CARD_FORMATS.some((f) => f.value === v);

export async function writePartZip(actor: Actor, event: any, guests: any[], firstIndex: number, out: NodeJS.WritableStream, onGuest?: () => void, format: CardFormat = 'PRINT_PDF'): Promise<void> {
  const ext = CARD_FORMATS.find((f) => f.value === format)!.ext;
  const zip = archiver('zip', { store: true }); // the PDFs are already compressed
  zip.on('warning', (e: Error) => console.warn('Card zip warning:', e.message));
  const written = new Promise<void>((resolve, reject) => { out.on('finish', () => resolve()); out.on('error', reject); });
  zip.pipe(out);
  const skipped: string[] = [];

  // the pass printed on a card is the guest's entry credential: a guest who has none yet gets one now (nothing is sent to them).
  const passFor = async (g: any): Promise<string | null> => {
    const existing = readAdmissionToken(g);
    if (existing) return existing;
    // a pass exists but its secret cannot be recovered (an old invitation): never replace it, that would break the card they already hold
    if (g.qrTokenHash) return null;
    const raw = generateSecureToken();
    const upd = await Invitee.updateOne({ _id: g._id, qrTokenHash: { $in: [null, undefined, ''] } } as any, { $set: { qrTokenHash: hashToken(raw), qrTokenCipher: encryptToken(raw) } });
    if (upd.modifiedCount !== 1) return readAdmissionToken((await Invitee.findById(g._id).select('+qrTokenCipher')) as any);
    g.qrTokenHash = hashToken(raw);
    g.qrTokenCipher = encryptToken(raw);
    await credentialService.recordIssuance({ invitee: g, tokenHash: hashToken(raw), source: 'SEND', actorId: actor.userId, actorRole: actor.role, organizerId: event.organizerId })
      .catch((e) => console.error('Credential history not recorded:', e?.message));
    return raw;
  };

  const makePdf = async (g: any): Promise<Buffer | null> => {
    const token = await passFor(g);
    if (!token) return null;
    const png = await invitationService.renderPassCard(event, g, token);
    // the image formats are the card itself; the PDFs put it on a page of its own shape
    if (format === 'PNG') return png;
    if (format === 'JPG') return sharp(png).flatten({ background: '#ffffff' }).jpeg({ quality: 90, chromaSubsampling: '4:4:4' }).toBuffer();
    const meta = await sharp(png).metadata();
    // the smaller PDF holds the card at half the size in each direction (still sharp on screen, a fraction of the file)
    const scale = format === 'WEB_PDF' ? 0.5 : 1;
    const pxW = Math.round((meta.width || 1536) * scale);
    const pxH = Math.round((meta.height || 2048) * scale);
    let flat = sharp(png).flatten({ background: '#ffffff' });
    if (scale !== 1) flat = flat.resize(pxW, pxH);
    const jpg = await flat.jpeg({ quality: format === 'WEB_PDF' ? 85 : 95, chromaSubsampling: '4:4:4' }).toBuffer();
    const pdf = await PDFDocument.create();
    pdf.setTitle(`${event.title}: ${g.name}`);
    pdf.setCreator('EventQRapp');
    const img = await pdf.embedJpg(jpg);
    // a card made for 9 x 14 cm (the Rotary card) is that size in both PDFs; the other designs' screen copy keeps the card's own shape
    const isNineByFourteen = Math.abs((meta.width || 1) / (meta.height || 1) - PRINT_PAGE.width / PRINT_PAGE.height) < 0.005;
    if (format === 'WEB_PDF' && !isNineByFourteen) {
      // the screen copy keeps the card's own shape
      const pageW = (pxW / scale) * PT_PER_PX;
      const pageH = (pxH / scale) * PT_PER_PX;
      pdf.addPage([pageW, pageH]).drawImage(img, { x: 0, y: 0, width: pageW, height: pageH });
    } else {
      // print (and the screen copy of a 9 × 14 cm card): always 9 × 14 cm. The whole card is fitted inside (never stretched or cut), and any margin continues the card's own edge.
      const { width: pageW, height: pageH } = PRINT_PAGE;
      const fit = Math.min(pageW / pxW, pageH / pxH);
      const w = pxW * fit;
      const h = pxH * fit;
      const x = (pageW - w) / 2;
      const y = (pageH - h) / 2;
      const page = pdf.addPage([pageW, pageH]);
      const margin = async (side: 'top' | 'bottom' | 'left' | 'right', box: { x: number; y: number; width: number; height: number }) =>
        page.drawImage(await pdf.embedJpg(await edgeStrip(jpg, side, pxW, pxH)), box);
      if (y > 0.5) {
        await margin('top', { x: 0, y: pageH - y - 1, width: pageW, height: y + 1 });
        await margin('bottom', { x: 0, y: 0, width: pageW, height: y + 1 });
      }
      if (x > 0.5) {
        await margin('left', { x: 0, y: 0, width: x + 1, height: pageH });
        await margin('right', { x: pageW - x - 1, y: 0, width: x + 1, height: pageH });
      }
      page.drawImage(img, { x, y, width: w, height: h });
    }
    return Buffer.from(await pdf.save());
  };

  // Making the cards locks the event (like sending an invitation): the guests will hold cards made from its details.
  // Marked before the first card is drawn, and without touching updatedAt so an open editor is not told the event changed.
  if (!event.cardsDownloadedAt) {
    await Event.updateOne({ _id: event._id, cardsDownloadedAt: { $in: [null, undefined] } } as any, { $set: { cardsDownloadedAt: new Date() } }, { timestamps: false });
    event.cardsDownloadedAt = new Date();
  }
  try {
    for (let i = 0; i < guests.length; i += RENDER_AT_A_TIME) {
      const slice = guests.slice(i, i + RENDER_AT_A_TIME);
      const pdfs = await Promise.all(slice.map((g) => makePdf(g).catch((e) => { console.error('Card not drawn:', e?.message); return null; })));
      // the guests whose card was made are "used" for billing from now on (a later send is not charged again)
      const made = slice.filter((_, k) => !!pdfs[k]).map((g) => g._id);
      if (made.length) await Invitee.updateMany({ _id: { $in: made } }, { $set: { cardDownloadedAt: new Date() } }, { timestamps: false });
      slice.forEach((g, k) => {
        const pdf = pdfs[k];
        if (!pdf) { skipped.push(g.name); return; }
        zip.append(pdf, { name: `${String(firstIndex + i + k + 1).padStart(4, '0')}-${safeName(g.name)}.${ext}` });
      });
      slice.forEach(() => onGuest?.());
    }
    if (skipped.length) {
      zip.append(`These guests have no card in this file:\n${skipped.map((n) => `- ${n}`).join('\n')}\n\nA guest whose earlier invitation cannot be redrawn keeps the card they already have; the others could not be drawn (try again).\n`, { name: '_not-included.txt' });
    }
    await zip.finalize();
    await written; // everything has reached `out` (a file is complete only now)
  } catch (err) {
    zip.abort();
    throw err;
  }
}

/** The organizer's notification list records a card download once, however many files it comes in */
export async function tellCardsDownloaded(event: any, count: number): Promise<void> {
  await alertService.notifyUser(event.organizerId, { type: 'CARDS', title: 'Invitation cards downloaded', message: `${count} invitation card${count === 1 ? ' was' : 's were'} prepared for download for "${event.title}".`, entityType: 'Event', entityId: event._id });
}

export const cardDownloadService = {
  /** Keeps the chosen guests under a plan id and says how many zip files they make. Only guests of this event are kept. */
  async plan(actor: Actor, eventId: string, inviteeIds: string[], sessionId?: string | null) {
    const event = await loadEvent(actor, eventId);
    // the session the list was filtered to (it names the zips); it must be one of this event's
    let session: any = null;
    if (sessionId) {
      session = mongoose.Types.ObjectId.isValid(sessionId) ? await Session.findOne({ _id: sessionId, eventId }).select('name').lean() : null;
      if (!session) throw fail(400, 'That session is not part of this event.');
    }
    const ids = [...new Set(inviteeIds.filter((i) => mongoose.Types.ObjectId.isValid(i)))];
    if (ids.length === 0) throw fail(400, 'Select at least one guest to download cards for.', 'NO_GUESTS_SELECTED');
    const found = await Invitee.find({ eventId, _id: { $in: ids } }).select('_id invitationStatus').sort({ createdAt: 1, _id: 1 }).lean();
    if (found.length === 0) throw fail(400, 'None of the selected guests are on this event.', 'NO_GUESTS_SELECTED');
    // Print and Digital both: a guest's invitation goes out first, then the printed card is made, so the digital pass and the card are the same one
    if ((event as any).invitationType === 'BOTH') {
      const notSent = found.filter((g: any) => g.invitationStatus !== 'SENT').length;
      if (notSent > 0) throw fail(409, `${notSent} of the selected ${notSent === 1 ? 'guest has' : 'guests have'} not been sent an invitation yet. Send the invitations first, then download their cards.`, 'INVITATIONS_NOT_SENT');
    }
    // Cards are paid for before they are made, just like sending: the same per-guest charge, and a guest already paid for (sent or downloaded) is not charged again
    const { billingService } = await import('./billing.service');
    // settled before any card is made, so a card made by an administrator does not count as activity from before per-channel prices
    await billingService.pricingModelOf(event);
    if (actor.role !== 'ADMIN') {
      await billingService.assertPaidFor(event, found.map((g: any) => String(g._id)), 'CARDS').catch((e: any) => {
        if (e?.message === 'PAYMENT_REQUIRED') throw fail(402, 'Please pay the bill for these cards first. Nothing was downloaded.', 'PAYMENT_REQUIRED');
        throw e;
      });
    }
    const plan = await CardDownloadPlan.create({
      eventId, userId: actor.userId, inviteeIds: found.map((g: any) => g._id), sessionId: session ? session._id : null, expiresAt: new Date(Date.now() + PLAN_MINUTES * 60 * 1000)
    });
    const sizes = zipSizes(found.length);
    const outer = zipFileNames(event.title, session ? session.name : null, 1)[0];
    return { planId: String(plan._id), total: found.length, zips: sizes.length, sizes, fileNames: zipFileNames(event.title, session ? session.name : null, sizes.length), /** the one file the person downloads */ fileName: outer, /** the kinds of file the cards can be downloaded as (the first is the default) */ formats: CARD_FORMATS.map(({ value, label }) => ({ value, label })), /** true when it holds smaller zips (more than 100 guests); false when it holds the PDFs directly */ nested: sizes.length > 1 };
  },

  /**
   * Streams ONE zip: part `part` (1-based) of a plan. Each guest has their own PDF holding their personal card at print quality.
   * Part 3 of 10 is always the same guests, so the parts can be fetched one after another to download every card.
   */
  async streamZip(actor: Actor, eventId: string, opts: { planId: string; part: number }, res: Response) {
    const event = await loadEvent(actor, eventId);
    const plan: any = mongoose.Types.ObjectId.isValid(opts.planId) ? await CardDownloadPlan.findOne({ _id: opts.planId, eventId, userId: actor.userId }).lean() : null;
    if (!plan) throw fail(404, 'This download has expired. Please start it again.', 'PLAN_EXPIRED');
    const sizes = zipSizes(plan.inviteeIds.length);
    const part = Math.floor(opts.part) || 1;
    if (part < 1 || part > sizes.length) throw fail(400, 'That part does not exist.');
    const zips = sizes.length;
    const total = plan.inviteeIds.length;
    const offset = sizes.slice(0, part - 1).reduce((a, b) => a + b, 0);
    const wanted = plan.inviteeIds.slice(offset, offset + sizes[part - 1]);
    const order = new Map<string, number>(wanted.map((id: any, i: number) => [String(id), i]));
    const guests = (await Invitee.find({ eventId, _id: { $in: wanted } }).select('+qrTokenCipher')).sort((a, b) => (order.get(String(a._id)) ?? 0) - (order.get(String(b._id)) ?? 0));
    const firstIndex = offset;

    const sess: any = plan.sessionId ? await Session.findOne({ _id: plan.sessionId, eventId }).select('name').lean() : null;
    const fileName = zipFileNames(event.title, sess ? sess.name : null, zips)[part - 1];
    res.status(200);
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="${asciiName(fileName)}"; filename*=UTF-8''${encodeURIComponent(fileName)}`);
    res.setHeader('X-Zip-Part', String(part));
    res.setHeader('X-Zip-Count', String(zips));
    res.setHeader('X-Guests-Total', String(total));
    res.setHeader('Access-Control-Expose-Headers', 'Content-Disposition, X-Zip-Part, X-Zip-Count, X-Guests-Total');

    await writePartZip(actor, event, guests, firstIndex, res, undefined, isCardFormat((opts as any).format) ? (opts as any).format : 'PRINT_PDF');
    if (part === 1) await tellCardsDownloaded(event, total);
  }
};
