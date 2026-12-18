"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.ROTARY_SAMPLE = exports.ROTARY_HEIGHT = exports.ROTARY_WIDTH = exports.ROTARY_DESIGN = void 0;
exports.rotaryDates = rotaryDates;
exports.renderRotaryCard = renderRotaryCard;
const fs_1 = __importDefault(require("fs"));
const sharp_1 = __importDefault(require("sharp"));
const assetPath_1 = require("../../utils/assetPath");
const fonts_1 = require("./fonts");
const masterCard_1 = require("./masterCard");
/**
 * The Rotary "Muktodhara" card (Figma "ROTARY", node 864:3). Everything but the guest's name, the event title (where Figma has "DISTRICT - 3240"), the dates, the venue, the QR code and the
 * card number is part of the artwork. Sizes are the Figma frame's pixels: 1064 x 1653 is 9 x 14 cm at 300 dpi.
 */
exports.ROTARY_DESIGN = 'ROTARY_MUKTODHARA';
exports.ROTARY_WIDTH = 1064;
exports.ROTARY_HEIGHT = 1653;
const INK = '#670705';
const CENTRE = exports.ROTARY_WIDTH / 2;
exports.ROTARY_SAMPLE = { title: 'District 3240 Muktodhara', primary: 'Abhiroop Guha Thakura', location: 'Sonajhuri, Shantiniketan', startIso: '2027-01-08T04:30:00.000Z', endIso: '2027-01-10T12:30:00.000Z', cardNumber: 'E00001' };
const ordinal = (d) => (d % 10 === 1 && d !== 11 ? 'ST' : d % 10 === 2 && d !== 12 ? 'ND' : d % 10 === 3 && d !== 13 ? 'RD' : 'TH');
/** "8TH, 9TH, 10TH JAN 2027" for up to three days, "8TH - 12TH JAN 2027" beyond that; months and years are added where they differ. */
function rotaryDates(startIso, endIso) {
    const local = (v) => {
        const t = v ? new Date(v).getTime() : NaN;
        if (Number.isNaN(t))
            return null;
        const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'numeric', year: 'numeric' }).formatToParts(t).map((x) => [x.type, Number(x.value)]));
        return { d: p.day, m: p.month, y: p.year, at: Date.UTC(p.year, p.month - 1, p.day) };
    };
    const a = local(startIso);
    if (!a)
        return [];
    const end = local(endIso);
    const b = end && end.at > a.at ? end : a;
    const month = (m) => ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'][m - 1];
    const day = (d) => [{ text: String(d) }, { text: ordinal(d), small: true }];
    const days = Math.round((b.at - a.at) / 86400000) + 1;
    if (a.m === b.m && a.y === b.y && days <= 3) {
        const list = Array.from({ length: days }, (_, i) => day(a.d + i));
        return [...list.flatMap((x, i) => (i ? [{ text: ', ' }, ...x] : x)), { text: ` ${month(a.m)} ${a.y}` }];
    }
    const first = [...day(a.d), ...(a.m !== b.m || a.y !== b.y ? [{ text: ` ${month(a.m)}${a.y !== b.y ? ` ${a.y}` : ''}` }] : [])];
    return [...first, { text: ' – ' }, ...day(b.d), { text: ` ${month(b.m)} ${b.y}` }];
}
const round2 = (n) => Math.round(n * 100) / 100;
let art;
async function renderRotaryCard(input) {
    await (0, fonts_1.ensureCardFonts)();
    art = art ?? fs_1.default.readFileSync((0, assetPath_1.assetPath)('cardTemplates', 'themes', 'rotary-muktodhara.jpg'));
    const text = (value, y, family, weight, size, extra = '', fill = INK) => `<text x="${CENTRE}" y="${y}" text-anchor="middle" font-family="${(0, fonts_1.fontStack)(family)}" font-weight="${weight}" font-size="${size}" fill="${fill}"${extra}>${value}</text>`;
    const svg = [];
    const layers = [];
    const name = (0, masterCard_1.clean)(input.primary).toLocaleUpperCase();
    if (name) {
        const w = await (0, masterCard_1.fit)(name, 'Orelega One', 400, 95, 48, 2, 900);
        // two lines fill the space between the divider and the badge; one line sits in the middle of it
        const first = w.lines.length > 1 ? 624 : 664;
        w.lines.forEach((line, i) => svg.push(text((0, masterCard_1.escapeXml)(line), first + i * 80, 'Orelega One', 400, w.size)));
    }
    // the event's title takes the line the Figma design gives to "DISTRICT - 3240", between the divider and the QR box
    const title = (0, masterCard_1.clean)(input.title).toLocaleUpperCase();
    if (title) {
        // (kept to the clear space between the two trees, with a pale edge so long titles still read against the leaves)
        const w = await (0, masterCard_1.fit)(title, 'Mulish', 600, 45, 24, 2, 720, -0.9);
        const lead = w.size * 1.1;
        const first = 1024 + w.size * 0.35 - ((w.lines.length - 1) * lead) / 2;
        w.lines.forEach((line, i) => svg.push(text((0, masterCard_1.escapeXml)(line), round2(first + i * lead), 'Mulish', 600, w.size, ' letter-spacing="-0.9" stroke="#FBEFD9" stroke-width="7" stroke-linejoin="round" paint-order="stroke"')));
    }
    const dates = rotaryDates(input.startIso, input.endIso);
    if (dates.length) {
        const spans = dates.map((p) => (p.small ? `<tspan font-size="29" dy="-13">${p.text}</tspan><tspan dy="13">&#8203;</tspan>` : p.text.startsWith(' ') ? `<tspan dx="11">${p.text.slice(1)}</tspan>` : `<tspan>${p.text}</tspan>`)).join('');
        svg.push(text(spans, 857, 'Libre Bodoni', 700, 44, ' xml:space="preserve"'));
    }
    const venue = (0, masterCard_1.clean)(input.location).toLocaleUpperCase();
    if (venue) {
        const w = await (0, masterCard_1.fit)(venue, 'Mulish', 700, 41, 24, 2, 860, -0.8);
        w.lines.forEach((line, i) => svg.push(text((0, masterCard_1.escapeXml)(line), (w.lines.length > 1 ? 908 : 927) + i * w.size, 'Mulish', 700, w.size, ' letter-spacing="-0.8"')));
    }
    if (input.qr) {
        svg.push('<rect x="401.5" y="1083" width="261" height="282" rx="27" fill="#ffffff"/>');
        layers.push({ input: await (0, sharp_1.default)(input.qr, { failOn: 'none' }).resize(237, 237, { fit: 'contain', background: '#ffffff' }).png().toBuffer(), left: 414, top: 1090 });
        if (input.cardNumber) {
            svg.push('<defs><radialGradient id="pill" cx="0.5" cy="0.5" r="0.5"><stop offset="0" stop-color="#DA1210"/><stop offset="0.5" stop-color="#AC0E0C"/><stop offset="1" stop-color="#7E0907"/></radialGradient></defs>');
            svg.push('<rect x="442.5" y="1335.5" width="179" height="57" rx="28.5" fill="url(#pill)" stroke="#ffffff" stroke-width="4"/>');
            svg.push(text((0, masterCard_1.escapeXml)(input.cardNumber), 1375, 'Mulish', 800, 32, ' letter-spacing="-0.64"', '#ffffff'));
        }
    }
    const overlay = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${exports.ROTARY_WIDTH}" height="${exports.ROTARY_HEIGHT}">${svg.join('')}</svg>`);
    const card = await (0, sharp_1.default)(art).composite([{ input: overlay, left: 0, top: 0 }, ...layers]).png().toBuffer();
    // full size for cards that are sent or printed; previews ask for a smaller one in the other designs' terms
    return input.scale ? (0, sharp_1.default)(card).resize(Math.round(masterCard_1.MASTER_WIDTH * input.scale)).png().toBuffer() : card;
}
