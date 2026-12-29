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
const artwork_1 = require("./artwork");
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
// the badge hugs its text: this much room on each side of it, never narrower than two heights and never wider than the card's clear space
const BADGE = { y: 732, h: 72, pad: 44, min: 144, max: 920 };
/** The pill at any width, centred on the card; its two gradients stretch with it (their numbers are Figma's, for the 543.839 wide frame) */
const badgeSvg = (width) => {
    const k = width / 543.839;
    return `<svg x="${round2(CENTRE - width / 2)}" y="${BADGE.y}" width="${width}" height="${BADGE.h}" overflow="visible"><defs><radialGradient id="badgeFill" cx="0" cy="0" r="1" gradientUnits="userSpaceOnUse" gradientTransform="translate(${round2(width / 2)} 36.1083) scale(${round2(246.916 * k)} 328.399)"><stop stop-color="#E51311"/><stop offset="1" stop-color="#7E0907"/></radialGradient><linearGradient id="badgeEdge" x1="${round2(318.501 * k)}" y1="151.304" x2="${round2(225.337 * k)}" y2="-79.3038" gradientUnits="userSpaceOnUse"><stop offset="0.2" stop-color="#FFC60A"/><stop offset="0.25" stop-color="#FCF1E2"/><stop offset="0.92" stop-color="#FDF9E9"/><stop offset="0.96" stop-color="#FB9C03"/></linearGradient></defs><rect x="2.07493" y="2.07493" width="${round2(width - 4.14986)}" height="67.85" rx="33.925" fill="url(#badgeFill)" stroke="url(#badgeEdge)" stroke-width="4.14986"/></svg>`;
};
const FOOD_COLOUR = { VEG: '#13A04B', NON_VEG: '#D3201B', NONE: null };
/** the food mark's box, under the QR code's number */
const FOOD = { x: 492, y: 1428, size: 80 };
/** The calendar and the map pin of the Figma design (frames 905:2 and 905:7, red like the badge): each sits in its own frame, 45 x 45 and 27 x 34.8 */
const ICON_GRADIENT = (id, cx, cy, r) => `<defs><radialGradient id="${id}" cx="0" cy="0" r="1" gradientUnits="userSpaceOnUse" gradientTransform="translate(${cx} ${cy}) scale(${r})"><stop stop-color="#E51311"/><stop offset="1" stop-color="#7E0907"/></radialGradient></defs>`;
const calendarIcon = (x, y) => `<g transform="translate(${round2(x + 5.6)} ${round2(y + 3.75)})">${ICON_GRADIENT('calFill', 16.9046, 18.7575, 17.8429)}<path d="M28.1471 3.75H26.2941V1.89706C26.2941 0.882353 25.4559 0 24.3971 0C23.3824 0 22.5 0.838235 22.5 1.89706V3.75H11.2941V1.89706C11.2941 0.882353 10.4559 0 9.39706 0C8.33824 0 7.54412 0.838235 7.54412 1.89706V3.75H5.64706C2.55882 3.75 0 6.26471 0 9.39706V31.8971C0 34.9853 2.51471 37.5441 5.64706 37.5441H28.1471C31.2353 37.5441 33.7941 35.0294 33.7941 31.8971V9.39706C33.7941 6.26471 31.2794 3.75 28.1471 3.75ZM9.39706 28.1471C8.38235 28.1471 7.5 27.3088 7.5 26.25C7.5 25.2353 8.33824 24.3529 9.39706 24.3529C10.4559 24.3529 11.2941 25.2353 11.2941 26.25C11.2941 27.3088 10.4559 28.1471 9.39706 28.1471ZM24.3971 28.1471H16.8971C15.8824 28.1471 15 27.3088 15 26.25C15 25.2353 15.8382 24.3529 16.8971 24.3529H24.3971C25.4118 24.3529 26.2941 25.1912 26.2941 26.25C26.2941 27.3088 25.4559 28.1471 24.3971 28.1471ZM30.0441 16.8971H3.79412V9.39706C3.79412 8.38235 4.63235 7.5 5.69118 7.5H7.58824V9.39706C7.58824 10.4118 8.42647 11.2941 9.4853 11.2941C10.5441 11.2941 11.3824 10.4559 11.3824 9.39706V7.5H22.6324V9.39706C22.6324 10.4118 23.4706 11.2941 24.5294 11.2941C25.5441 11.2941 26.4265 10.4559 26.4265 9.39706V7.5H28.3235C29.3382 7.5 30.2206 8.33824 30.2206 9.39706V16.8971H30.0441Z" fill="url(#calFill)"/></g>`;
const pinIcon = (x, y) => `<g transform="translate(${x} ${y})">${ICON_GRADIENT('pinFill', 13.4921, 17.3958, 15.5666)}<path d="M13.4793 0C6.03675 0 0 6.03675 0 13.4793C0 20.7565 12.4456 33.9877 12.9832 34.5666C13.1072 34.6907 13.3139 34.7734 13.4793 34.7734C13.6447 34.7734 13.8515 34.6907 13.9755 34.5666C14.513 34.0291 26.9587 20.7565 26.9587 13.4793C27 6.03675 20.9219 0 13.4793 0ZM13.4793 19.2266C10.2956 19.2266 7.73201 16.6631 7.73201 13.4793C7.73201 10.2956 10.2956 7.73201 13.4793 7.73201C16.6631 7.73201 19.2266 10.2956 19.2266 13.4793C19.2266 16.6631 16.6631 19.2266 13.4793 19.2266Z" fill="url(#pinFill)"/></g>`;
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
// the design's frames: the calendar's is 45 wide and 14 before the dates, the pin's 27 wide and 9 before the venue
const CAL = { w: 45, gap: 14 };
const PIN = { w: 27, gap: 9 };
/** The width a line of text really takes: it is drawn alone and its edges trimmed (more exact than adding up glyph widths when raised letters and tracking are involved) */
async function inkWidth(attrs, inner) {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1400" height="160"><text x="60" y="110" ${attrs}>${inner}</text></svg>`;
    const trimmed = await (0, sharp_1.default)(Buffer.from(svg)).png().toBuffer().then((b) => (0, sharp_1.default)(b).trim({ threshold: 20 }).toBuffer({ resolveWithObject: true }));
    return trimmed.info.width;
}
const round2 = (n) => Math.round(n * 100) / 100;
async function renderRotaryCard(input) {
    await (0, fonts_1.ensureCardFonts)();
    const art = await (0, artwork_1.artwork)('rotary-muktodhara', () => fs_1.default.readFileSync((0, assetPath_1.assetPath)('cardTemplates', 'themes', 'rotary-muktodhara.jpg')));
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
        // short words (ROTARIAN) are widely spaced as in the design; a longer line is set closer so it keeps its size
        const wide = badge.length <= 12;
        const w = await (0, masterCard_1.fit)(badge, 'Mulish', 600, 38, 18, 1, BADGE.max - 2 * BADGE.pad, wide ? 11 : 5);
        const spacing = Math.max(2, Math.round(w.size * (wide ? 0.3 : 0.13)));
        const ink = await inkWidth(`font-family="${(0, fonts_1.fontStack)('Mulish')}" font-weight="600" font-size="${w.size}" letter-spacing="${spacing}"`, (0, masterCard_1.escapeXml)(w.lines[0]));
        svg.push(badgeSvg(Math.min(BADGE.max, Math.max(BADGE.min, Math.ceil(ink) + 2 * BADGE.pad))));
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
        const total = CAL.w + CAL.gap + width;
        svg.push(calendarIcon(round2(CENTRE - total / 2), 819));
        svg.push(`<text x="${round2(CENTRE + (CAL.w + CAL.gap) / 2)}" y="857" text-anchor="middle" font-family="${(0, fonts_1.fontStack)('Libre Bodoni')}" font-weight="700" font-size="44" fill="${INK}" xml:space="preserve">${spans}</text>`);
    }
    const venue = (0, masterCard_1.clean)(input.location).toLocaleUpperCase();
    if (venue) {
        const w = await (0, masterCard_1.fit)(venue, 'Mulish', 700, 41, 24, 2, 860, -0.8);
        const widest = Math.max(...(await Promise.all(w.lines.map((l) => inkWidth(`font-family="${(0, fonts_1.fontStack)('Mulish')}" font-weight="700" font-size="${w.size}" letter-spacing="-0.8"`, (0, masterCard_1.escapeXml)(l))))));
        const shift = (PIN.w + PIN.gap) / 2;
        const first = w.lines.length > 1 ? 908 : 927;
        w.lines.forEach((line, i) => svg.push(`<text x="${round2(CENTRE + shift)}" y="${first + i * w.size}" text-anchor="middle" font-family="${(0, fonts_1.fontStack)('Mulish')}" font-weight="700" font-size="${w.size}" letter-spacing="-0.8" fill="${INK}">${(0, masterCard_1.escapeXml)(line)}</text>`));
        // a map pin stands before the venue, level with its first line
        svg.push(pinIcon(round2(CENTRE + shift - widest / 2 - PIN.gap - PIN.w), round2(first - 32.8)));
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
    const card = await (0, artwork_1.onArtwork)(art).composite([{ input: overlay, left: 0, top: 0 }, ...layers]).png().toBuffer();
    // full size for cards that are sent or printed; previews ask for a smaller one in the other designs' terms
    return input.scale ? (0, sharp_1.default)(card).resize(Math.round(masterCard_1.MASTER_WIDTH * input.scale)).png().toBuffer() : card;
}
