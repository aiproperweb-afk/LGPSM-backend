import fs from 'fs';
import sharp from 'sharp';
import { artwork, onArtwork } from './artwork';
import { assetPath } from '../../utils/assetPath';
import { ensureCardFonts, fontStack, measureText } from './fonts';

/**
 * The master invitation card (Figma "Master Card"): one fixed watercolour background and a column of details that is laid out
 * from what the card actually has to say. Nothing is positioned by slot: when a detail is switched off (logo, QR code, additional
 * information) the rest closes up and the whole column stays centred on the card, exactly like the designers' variants.
 *
 *   logo · title · primary info · secondary info · QR code + "Scan QR Code" · date & time · rule · location
 *
 * All sizes are in Figma pixels on the 393 x 682 card and scaled at the end.
 */
export const MASTER_WIDTH = 393;
export const MASTER_HEIGHT = 682;

const INK = '#004387';
const ORANGE = '#EF851A';
const CONTENT_WIDTH = 345;
const LINE_HEIGHT = 1.2102; // Inter's "normal" line height
const ASCENT = 0.96875; // Inter's ascent, in em: where the baseline sits in a line box
const LOGO = 90;
const LOGO_MAX_WIDTH = 220;
const QR_BOX = 160;
const BORDER = 1.746;
const SCALE_DEFAULT = 2;
const TOP_MIN = 20;

export interface MasterCardInput {
  /** each detail is left out of the card when empty */
  title?: string;
  /** the first additional-information line (orange, bold) */
  primary?: string;
  /** the second additional-information line */
  secondary?: string;
  dateTime?: string;
  /** the same moment in parts, for a card that sets the date large; given only for a one-day event */
  date?: { month: string; weekday: string; day: string; time: string } | null;
  location?: string;
  /** event logo / picture (any image sharp reads); `useSampleLogo` shows the designers' placeholder on previews */
  logo?: Buffer | null;
  useSampleLogo?: boolean;
  /** QR code PNG; when absent the QR box and its caption are left out */
  qr?: Buffer | null;
  scanLabel?: string;
  scale?: number;
}

type Layer = { input: Buffer; left: number; top: number };
interface Block {
  height: number;
  draw: (top: number, svg: string[], layers: Layer[]) => void;
}

const round = (n: number) => Math.round(n * 100) / 100;
export const escapeXml = (t: string) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
// eslint-disable-next-line no-control-regex
export const clean = (t?: string) => (t || '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200);

export interface Wrapped { lines: string[]; size: number }

// the size wording may be made as small as, to stay within the design's lines, before it is cut short
const SMALLEST = 7;

/** Wraps `text` to `width` in at most `maxLines` lines, shrinking from `size` to `minSize` first; ends in "…" only as a last resort. */
export async function fit(text: string, family: string, weight: number, size: number, minSize: number, maxLines: number, width: number = CONTENT_WIDTH, tracking = 0): Promise<Wrapped> {
  const words = text.split(' ').filter(Boolean);
  // (letters set apart take more room; set closer, the measured width is already enough)
  const widthAt = async (t: string, s: number) => (await measureText(t, family, weight, s)) + Math.max(0, tracking) * Math.max(0, t.length - 1);
  const wrapAt = async (s: number): Promise<string[]> => {
    const lines: string[] = [];
    let current = '';
    for (const w of words) {
      const next = current ? `${current} ${w}` : w;
      if (!current || (await widthAt(next, s)) <= width) current = next;
      else { lines.push(current); current = w; }
    }
    if (current) lines.push(current);
    return lines;
  };
  const fits = async (lines: string[], s: number) => lines.length <= maxLines && (await Promise.all(lines.map((l) => widthAt(l, s)))).every((w) => w <= width + 0.5);
  let s = size;
  let lines = await wrapAt(s);
  if (!(await fits(lines, s))) {
    // the largest half-point size that fits, found by halving (smaller letters never need more lines)
    let low = 1;
    let high = Math.max(0, Math.floor((size - minSize) * 2));
    s = round(size - high / 2);
    lines = await wrapAt(s);
    while (low < high) {
      const steps = Math.floor((low + high) / 2);
      const smaller = round(size - steps / 2);
      const attempt = await wrapAt(smaller);
      if (await fits(attempt, smaller)) { high = steps; s = smaller; lines = attempt; }
      else low = steps + 1;
    }
  }
  if (!(await fits(lines, s))) {
    // last resort: keep the first lines and shorten the final one with an ellipsis
    lines = lines.slice(0, maxLines);
    let last = lines[lines.length - 1] || '';
    while (last.length > 1 && (await widthAt(`${last}…`, s)) > width) last = last.slice(0, -1).trimEnd();
    lines[lines.length - 1] = `${last}…`;
  }
  return { lines, size: s };
}

const heightOf = (w: Wrapped) => w.lines.length * w.size * LINE_HEIGHT;
const textSvg = (w: Wrapped, top: number, weight: number, color: string, s: number) =>
  w.lines.map((line, i) => `<text x="${round((MASTER_WIDTH / 2) * s)}" y="${round((top + i * w.size * LINE_HEIGHT + w.size * ASCENT) * s)}" text-anchor="middle" font-family="${fontStack('Inter')}" font-weight="${weight}" font-size="${round(w.size * s)}" fill="${color}">${escapeXml(line)}</text>`).join('');

let backgroundCache: Buffer | null = null;
const background = () => (backgroundCache ??= fs.readFileSync(assetPath('cardTemplates', 'master', 'background.png')));
let sampleLogoCache: Buffer | null = null;
const sampleLogo = () => (sampleLogoCache ??= fs.readFileSync(assetPath('cardTemplates', 'master', 'sample-logo.png')));

/** The designers' own wording, for the template's preview */
export const MASTER_SAMPLE = {
  title: 'Annual Business Leadership and Innovation Summit 26',
  primary: 'PWT',
  secondary: '#PWT-05',
  dateTime: 'Thu 31 Dec 2026 2:00 PM – Fri 1 Jan 2027 4:00 PM',
  location: 'Grand Ballroom, 25 Park Street, Kolkata, WB, India',
  scanLabel: 'Scan QR Code',
};

export async function renderMasterCard(input: MasterCardInput): Promise<Buffer> {
  await ensureCardFonts();
  const s = input.scale && input.scale > 0 ? input.scale : SCALE_DEFAULT;
  const width = Math.round(MASTER_WIDTH * s);
  const height = Math.round(MASTER_HEIGHT * s);

  const title = clean(input.title);
  const primary = clean(input.primary);
  const secondary = clean(input.secondary);
  const when = clean(input.dateTime);
  const where = clean(input.location);
  const logo = input.logo || (input.useSampleLogo ? sampleLogo() : null);
  const qr = input.qr || null;

  const blocks: Block[] = [];
  const gaps: number[] = []; // the gap before each block (the first has none)
  const add = (block: Block, gap: number) => { gaps.push(blocks.length ? gap : 0); blocks.push(block); };

  if (logo) {
    // the whole logo, never cut: up to LOGO tall, and wider than tall when the logo is (a name-style logo stays readable)
    const { data: png, info } = await sharp(logo, { failOn: 'none' }).rotate().resize(Math.round(LOGO_MAX_WIDTH * s), Math.round(LOGO * s), { fit: 'inside' }).png().toBuffer({ resolveWithObject: true });
    const drop = Math.round((LOGO * s - info.height) / 2);
    add({ height: LOGO, draw: (top, _svg, layers) => { layers.push({ input: png, left: Math.round((MASTER_WIDTH * s - info.width) / 2), top: Math.round(top * s) + drop }); } }, 0);
  }
  if (title) {
    const t = await fit(title, 'Inter', 700, 26, SMALLEST, 3);
    add({ height: heightOf(t), draw: (top, svg) => { svg.push(textSvg(t, top, 700, INK, s)); } }, 14);
  }
  if (primary || secondary) {
    const a = primary ? await fit(primary, 'Inter', 700, 22, SMALLEST, 1) : null;
    const b = secondary ? await fit(secondary, 'Inter', 500, 14, SMALLEST, 1) : null;
    add({
      height: (a ? heightOf(a) : 0) + (a && b ? 8 : 0) + (b ? heightOf(b) : 0),
      draw: (top, svg) => {
        let y = top;
        if (a) { svg.push(textSvg(a, y, 700, ORANGE, s)); y += heightOf(a) + 8; }
        if (b) svg.push(textSvg(b, y, 500, INK, s));
      },
    }, 19);
  }

  const qrBlock = async (box: number): Promise<Block> => {
    const inner = Math.round((box - 16) * s);
    const png = await sharp(qr!, { failOn: 'none' }).resize(inner, inner, { fit: 'contain', background: '#ffffff' }).png().toBuffer();
    const scan = await fit(clean(input.scanLabel) || 'Scan QR Code', 'Inter', 500, 14, 10, 1);
    return {
      height: box + 8 + heightOf(scan),
      draw: (top, svg, layers) => {
        const x = (MASTER_WIDTH - box) / 2;
        svg.push(`<rect x="${round((x + BORDER / 2) * s)}" y="${round((top + BORDER / 2) * s)}" width="${round((box - BORDER) * s)}" height="${round((box - BORDER) * s)}" fill="#ffffff" stroke="${INK}" stroke-width="${round(BORDER * s)}"/>`);
        layers.push({ input: png, left: Math.round((x + 8) * s), top: Math.round((top + 8) * s) });
        svg.push(textSvg(scan, top + box + 8, 500, INK, s));
      },
    };
  };
  let qrIndex = -1;
  if (qr) { qrIndex = blocks.length; add(await qrBlock(QR_BOX), 38); }

  if (when || where) {
    const d = when ? await fit(when, 'Inter', 700, 18, SMALLEST, 2) : null;
    const l = where ? await fit(where, 'Inter', 400, 18, SMALLEST, 2) : null;
    add({
      height: (d ? heightOf(d) : 0) + (d && l ? 21 : 0) + (l ? heightOf(l) : 0),
      draw: (top, svg) => {
        let y = top;
        if (d) { svg.push(textSvg(d, y, 700, INK, s)); y += heightOf(d) + 10; }
        if (d && l) {
          const x1 = round(((MASTER_WIDTH - CONTENT_WIDTH) / 2) * s);
          const x2 = round(((MASTER_WIDTH + CONTENT_WIDTH) / 2) * s);
          svg.push(`<line x1="${x1}" y1="${round((y + 0.5) * s)}" x2="${x2}" y2="${round((y + 0.5) * s)}" stroke="${INK}" stroke-opacity="0.5" stroke-width="${round(s)}"/>`);
          y += 11;
        }
        if (l) svg.push(textSvg(l, y, 400, INK, s));
      },
    }, qr ? 20 : 24);
  }

  // the column is centred on the card; when it is too tall the QR box shrinks, then the gaps
  const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
  const total = () => sum(blocks.map((b) => b.height)) + sum(gaps);
  const room = MASTER_HEIGHT - 2 * TOP_MIN;
  if (qr && total() > room) {
    for (let box = QR_BOX - 10; box >= 110 && total() > room; box -= 10) blocks[qrIndex] = await qrBlock(box);
  }
  const squeeze = total() > room ? Math.max(0.3, (room - sum(blocks.map((b) => b.height))) / Math.max(1, sum(gaps))) : 1;
  const used = sum(blocks.map((b) => b.height)) + sum(gaps) * squeeze;
  let y = Math.max(TOP_MIN, (MASTER_HEIGHT - used) / 2);

  const svg: string[] = [];
  const layers: Layer[] = [];
  blocks.forEach((block, i) => {
    y += gaps[i] * squeeze;
    block.draw(y, svg, layers);
    y += block.height;
  });

  const base = await artwork('master', background, { width, height });
  // text and the QR box first, then the pictures on top (the QR code sits inside its box)
  const composites: Layer[] = [];
  if (svg.length) composites.push({ input: Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${svg.join('')}</svg>`), left: 0, top: 0 });
  composites.push(...layers);
  return onArtwork(base).composite(composites).png({ compressionLevel: 4 }).toBuffer();
}
