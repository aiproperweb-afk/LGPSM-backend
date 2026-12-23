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
// the red badge under the guest's name (Figma "ROTARIAN 1", its lettering left out: the text on it is the guest's secondary information)
const BADGE = { x: 260, y: 732, w: 543.839, h: 72 };
const BADGE_SVG = `<svg x="${BADGE.x}" y="${BADGE.y}" width="${BADGE.w}" height="${BADGE.h}" viewBox="0 0 543.839 72" overflow="visible"><defs><radialGradient id="badgeFill" cx="0" cy="0" r="1" gradientUnits="userSpaceOnUse" gradientTransform="translate(271.94 36.1083) scale(246.916 328.399)"><stop stop-color="#E51311"/><stop offset="1" stop-color="#7E0907"/></radialGradient><linearGradient id="badgeEdge" x1="318.501" y1="151.304" x2="225.337" y2="-79.3038" gradientUnits="userSpaceOnUse"><stop offset="0.2" stop-color="#FFC60A"/><stop offset="0.25" stop-color="#FCF1E2"/><stop offset="0.92" stop-color="#FDF9E9"/><stop offset="0.96" stop-color="#FB9C03"/></linearGradient></defs><path d="M507.859 2.07493H35.9793C17.2544 2.07493 2.07493 17.2544 2.07493 35.9792V36.0207C2.07493 54.7456 17.2544 69.9251 35.9793 69.9251H507.859C526.584 69.9251 541.764 54.7456 541.764 36.0207V35.9792C541.764 17.2544 526.584 2.07493 507.859 2.07493Z" fill="url(#badgeFill)" stroke-width="4.14986" stroke-miterlimit="10" stroke="url(#badgeEdge)"/></svg>`;
const FOOD_COLOUR = { VEG: '#13A04B', NON_VEG: '#D3201B', NONE: null };
/** the food mark's box, under the QR code's number */
const FOOD = { x: 492, y: 1428, size: 80 };
/** A calendar (for the dates) and a map pin (for the venue), in the card's ink, drawn in a 40 x 40 box at (x, y) */
const calendarIcon = (x, y) => `<g transform="translate(${x} ${y})" fill="none" stroke="${INK}" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"><rect x="4.5" y="8.5" width="31" height="27" rx="4.5"/><path d="M4.5 17.5h31M12.5 4.5v8M27.5 4.5v8"/><g fill="${INK}" stroke="none"><rect x="10.5" y="22.5" width="5" height="5" rx="1"/><rect x="17.5" y="22.5" width="5" height="5" rx="1"/><rect x="24.5" y="22.5" width="5" height="5" rx="1"/></g></g>`;
const pinIcon = (x, y) => `<g transform="translate(${x} ${y})"><path d="M20 38C20 38 6.5 25 6.5 15.5a13.5 13.5 0 0 1 27 0C33.5 25 20 38 20 38z" fill="${INK}"/><circle cx="20" cy="15.5" r="5.2" fill="#FBEFD9"/></g>`;
const CENTRE = exports.ROTARY_WIDTH / 2;
exports.ROTARY_SAMPLE = { title: 'District 3240 Muktodhara', primary: 'Abhiroop Guha Thakura', location: 'Sonajhuri, Shantiniketan', secondary: 'Rotarian', food: 'VEG', startIso: '2027-01-08T04:30:00.000Z', endIso: '2027-01-10T12:30:00.000Z', cardNumber: 'E00001' };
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
const ICON = 40;
const GAP = 14;
/** The width a line of text really takes: it is drawn alone and its edges trimmed (more exact than adding up glyph widths when raised letters and tracking are involved) */
async function inkWidth(attrs, inner) {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1400" height="160"><text x="60" y="110" ${attrs}>${inner}</text></svg>`;
    const trimmed = await (0, sharp_1.default)(Buffer.from(svg)).png().toBuffer().then((b) => (0, sharp_1.default)(b).trim({ threshold: 20 }).toBuffer({ resolveWithObject: true }));
    return trimmed.info.width;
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
    // the badge under the name carries the guest's secondary information (Figma has "ROTARIAN" there); with nothing to say there is no badge
    const badge = (0, masterCard_1.clean)(input.secondary).toLocaleUpperCase();
    if (badge) {
        svg.push(BADGE_SVG);
        // short words (ROTARIAN) are widely spaced as in the design; a longer line is set closer so it keeps its size
        const wide = badge.length <= 12;
        const w = await (0, masterCard_1.fit)(badge, 'Mulish', 600, 38, 18, 1, 480, wide ? 11 : 5);
        const spacing = Math.max(2, Math.round(w.size * (wide ? 0.3 : 0.13)));
        // (the space after the last letter is part of the spacing: the text is nudged back to the middle)
        svg.push(text((0, masterCard_1.escapeXml)(w.lines[0]), round2(BADGE.y + 36 + w.size * 0.35), 'Mulish', 600, w.size, ` letter-spacing="${spacing}" dx="${spacing / 2}"`, '#ffffff'));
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
        // a calendar stands before the dates; the two are centred together
        const width = await inkWidth(`font-family="${(0, fonts_1.fontStack)('Libre Bodoni')}" font-weight="700" font-size="44" xml:space="preserve"`, spans);
        const total = ICON + GAP + width;
        svg.push(calendarIcon(round2(CENTRE - total / 2), 821));
        svg.push(`<text x="${round2(CENTRE + (ICON + GAP) / 2)}" y="857" text-anchor="middle" font-family="${(0, fonts_1.fontStack)('Libre Bodoni')}" font-weight="700" font-size="44" fill="${INK}" xml:space="preserve">${spans}</text>`);
    }
    const venue = (0, masterCard_1.clean)(input.location).toLocaleUpperCase();
    if (venue) {
        const w = await (0, masterCard_1.fit)(venue, 'Mulish', 700, 41, 24, 2, 860, -0.8);
        const widest = Math.max(...(await Promise.all(w.lines.map((l) => inkWidth(`font-family="${(0, fonts_1.fontStack)('Mulish')}" font-weight="700" font-size="${w.size}" letter-spacing="-0.8"`, (0, masterCard_1.escapeXml)(l))))));
        const shift = (ICON + GAP) / 2;
        const first = w.lines.length > 1 ? 908 : 927;
        w.lines.forEach((line, i) => svg.push(`<text x="${round2(CENTRE + shift)}" y="${first + i * w.size}" text-anchor="middle" font-family="${(0, fonts_1.fontStack)('Mulish')}" font-weight="700" font-size="${w.size}" letter-spacing="-0.8" fill="${INK}">${(0, masterCard_1.escapeXml)(line)}</text>`));
        // a map pin stands before the venue, level with its first line
        svg.push(pinIcon(round2(CENTRE + shift - widest / 2 - GAP - ICON), first - 31));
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
    const dye = input.food ? FOOD_COLOUR[input.food] : undefined;
    if (input.food) {
        // a white box with the food's circle: green for veg, red for non-veg, white for none (a faint edge keeps the white one visible)
        svg.push(`<rect x="${FOOD.x}" y="${FOOD.y}" width="${FOOD.size}" height="${FOOD.size}" rx="16" fill="#ffffff" stroke="#670705" stroke-opacity="0.25" stroke-width="2"/>`);
        svg.push(`<circle cx="${FOOD.x + FOOD.size / 2}" cy="${FOOD.y + FOOD.size / 2}" r="22" fill="${dye ?? '#ffffff'}"${dye ? '' : ' stroke="#CFC6BA" stroke-width="2.5"'}/>`);
    }
    const overlay = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${exports.ROTARY_WIDTH}" height="${exports.ROTARY_HEIGHT}">${svg.join('')}</svg>`);
    const card = await (0, sharp_1.default)(art).composite([{ input: overlay, left: 0, top: 0 }, ...layers]).png().toBuffer();
    // full size for cards that are sent or printed; previews ask for a smaller one in the other designs' terms
    return input.scale ? (0, sharp_1.default)(card).resize(Math.round(masterCard_1.MASTER_WIDTH * input.scale)).png().toBuffer() : card;
}
