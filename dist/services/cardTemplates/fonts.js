"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.fontFileFor = exports.fontStack = exports.FALLBACK_FAMILIES = exports.FONT_DIR = void 0;
exports.ensureCardFonts = ensureCardFonts;
exports.measureText = measureText;
const fs_1 = __importDefault(require("fs"));
const os_1 = __importDefault(require("os"));
const path_1 = __importDefault(require("path"));
const sharp_1 = __importDefault(require("sharp"));
const assetPath_1 = require("../../utils/assetPath");
// Invitation text is drawn by sharp (libvips + librsvg + Pango). The server's own fonts are unpredictable: a bare
// container has almost none, and none of them cover the designers' typefaces or Bengali / Devanagari names. So the
// fonts the templates need ship with the app and are registered with the renderer once per process, through sharp's
// `fontfile` option, which needs no environment variable and no system configuration.
exports.FONT_DIR = (0, assetPath_1.assetPath)('cardTemplates', 'fonts');
// (family, weight) used by the designs -> file in FONT_DIR
const FONT_FILES = {
    'Inter:400': 'Inter-Regular.ttf',
    'Inter:500': 'Inter-Medium.ttf',
    'Inter:600': 'Inter-SemiBold.ttf',
    'Inter:700': 'Inter-Bold.ttf',
    'Alexandria:400': 'Alexandria-Regular.ttf',
    'Alexandria:500': 'Alexandria-Medium.ttf',
    'Alkatra:600': 'Alkatra-SemiBold.ttf',
    'Ancizar Serif:400': 'AncizarSerif-Regular.ttf',
    'Alex Brush:400': 'AlexBrush-Regular.ttf',
    'Birthstone:400': 'Birthstone-Regular.ttf',
    'Playfair Display:400': 'PlayfairDisplay-Regular.ttf',
    'Playfair Display:600': 'PlayfairDisplay-SemiBold.ttf',
    'Playfair Display:700': 'PlayfairDisplay-Bold.ttf',
    'Manrope:500': 'Manrope-Medium.ttf',
    'Manrope:700': 'Manrope-Bold.ttf',
    'Poppins:500': 'Poppins-Medium.ttf',
    'Poppins:600': 'Poppins-SemiBold.ttf',
    'Montserrat:400': 'Montserrat-Regular.ttf',
    'Montserrat:500': 'Montserrat-Medium.ttf',
    'Montserrat:700': 'Montserrat-Bold.ttf',
    'Judson:700': 'Judson-Bold.ttf',
    'Lobster Two:400': 'LobsterTwo-Regular.ttf',
    'Alice:400': 'Alice-Regular.ttf',
    'Luckiest Guy:400': 'LuckiestGuy-Regular.ttf',
    'Alkatra:500': 'Alkatra-Medium.ttf',
    'Abril Fatface:400': 'AbrilFatface-Regular.ttf',
    'Nunito:400': 'Nunito-Regular.ttf',
    'Nunito:700': 'Nunito-Bold.ttf',
    'Chewy:400': 'Chewy-Regular.ttf',
    'Young Serif:400': 'YoungSerif-Regular.ttf',
    'Abhaya Libre ExtraBold:800': 'AbhayaLibre-ExtraBold.ttf',
    'Alan Sans:400': 'AlanSans-Regular.ttf',
    'Alegreya SC:400': 'AlegreyaSC-Regular.ttf',
    'Alegreya SC:700': 'AlegreyaSC-Bold.ttf',
    'Aleo:400': 'Aleo-Regular.ttf',
    'Aleo:500': 'Aleo-Medium.ttf',
    'Ancizar Serif:600': 'AncizarSerif-SemiBold.ttf',
    'Berkshire Swash:400': 'BerkshireSwash-Regular.ttf',
    'Bigshot One:400': 'BigshotOne-Regular.ttf',
    'Chonburi:400': 'Chonburi-Regular.ttf',
    'Cinzel:700': 'Cinzel-Bold.ttf',
    'Cinzel Decorative:700': 'CinzelDecorative-Bold.ttf',
    'IM Fell Great Primer:400': 'IMFellGreatPrimer-Regular.ttf',
    'Inria Serif:400': 'InriaSerif-Regular.ttf',
    'Inria Serif:700': 'InriaSerif-Bold.ttf',
    'Inknut Antiqua:700': 'InknutAntiqua-Bold.ttf',
    'Bebas Neue:400': 'BebasNeue-Regular.ttf',
    'Poppins:400': 'Poppins-Regular.ttf',
    'Kalnia:400': 'Kalnia-Regular.ttf',
    'Kantumruy Pro:400': 'KantumruyPro-Regular.ttf',
    'Poppins:700': 'Poppins-Bold.ttf',
    'Tomorrow:400': 'Tomorrow-Regular.ttf',
    'Tomorrow:700': 'Tomorrow-Bold.ttf',
    'Tomorrow Medium:500': 'Tomorrow-Medium.ttf',
    'BBH Hegarty:400': 'BBHHegarty-Regular.ttf',
    'BBH Bogle:400': 'BBHBogle-Regular.ttf',
    'BBH Bartle:400': 'BBHBartle-Regular.ttf',
    'Koulen:400': 'Koulen-Regular.ttf',
    'Kode Mono:500': 'KodeMono-Medium.ttf',
    'Iosevka Charon Mono:700': 'IosevkaCharonMono-Bold.ttf',
    'Anton:400': 'Anton-Regular.ttf',
    'Rubik:700': 'Rubik-Bold.ttf',
    'Inter:800': 'Inter-ExtraBold.ttf',
    'Libre Caslon Display:400': 'LibreCaslonDisplay-Regular.ttf',
    'Orelega One:400': 'OrelegaOne-Regular.ttf',
    'Mulish:600': 'Mulish-SemiBold.ttf',
    'Mulish:700': 'Mulish-Bold.ttf',
    'Mulish:800': 'Mulish-ExtraBold.ttf',
    'Libre Bodoni:700': 'LibreBodoni-Bold.ttf',
};
/** Families tried, in order, when a glyph is missing (Bengali and Devanagari names, for example). */
exports.FALLBACK_FAMILIES = ['Noto Sans Bengali', 'Noto Sans Devanagari', 'Inter'];
const fontStack = (family) => `${family}, ${exports.FALLBACK_FAMILIES.join(', ')}, sans-serif`;
exports.fontStack = fontStack;
const fontFileFor = (family, weight) => {
    const exact = FONT_FILES[`${family}:${weight}`];
    if (exact)
        return path_1.default.join(exports.FONT_DIR, exact);
    // nearest available weight of the same family
    const candidates = Object.keys(FONT_FILES).filter((k) => k.startsWith(`${family}:`));
    if (candidates.length === 0)
        return null;
    const best = candidates.sort((a, b) => Math.abs(+a.split(':')[1] - weight) - Math.abs(+b.split(':')[1] - weight))[0];
    return path_1.default.join(exports.FONT_DIR, FONT_FILES[best]);
};
exports.fontFileFor = fontFileFor;
/**
 * Tells the text renderer about the bundled fonts before it starts. It draws on several threads and each one keeps its own list of fonts, so
 * a font added later is only sure to be known to the thread that added it: guests of one event could get cards in different fonts. Named in
 * the configuration it starts from, every thread has them all from the first card on. Must run before anything draws text.
 */
function installFonts() {
    if (process.env.FONTCONFIG_FILE || !fs_1.default.existsSync(exports.FONT_DIR))
        return; // (a host with its own arrangement keeps it)
    try {
        // a private folder of our own: a shared temporary folder is open to other users of the machine
        const dir = fs_1.default.mkdtempSync(path_1.default.join(os_1.default.tmpdir(), 'card-fonts-'));
        const xml = (t) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;');
        const file = path_1.default.join(dir, 'fonts.conf');
        fs_1.default.writeFileSync(file, `<?xml version="1.0"?><!DOCTYPE fontconfig SYSTEM "fonts.dtd"><fontconfig><include ignore_missing="yes">/etc/fonts/fonts.conf</include><dir>${xml(exports.FONT_DIR)}</dir><cachedir>${xml(path_1.default.join(dir, 'cache'))}</cachedir></fontconfig>`);
        process.env.FONTCONFIG_FILE = file;
    }
    catch (err) {
        console.warn('[cards] Fonts could not be set up for every thread:', err instanceof Error ? err.message : 'unknown error');
    }
}
if (process.env.NODE_ENV !== 'test')
    installFonts();
let registration = null;
/** Registers every bundled font with the renderer. Safe to call repeatedly; the work happens once. */
function ensureCardFonts() {
    if (!registration) {
        registration = (async () => {
            if (!fs_1.default.existsSync(exports.FONT_DIR)) {
                console.warn('[cards] Bundled fonts not found at', exports.FONT_DIR, '- card text will use whatever fonts the system has');
                return;
            }
            for (const file of fs_1.default.readdirSync(exports.FONT_DIR).filter((f) => f.endsWith('.ttf'))) {
                try {
                    await (0, sharp_1.default)({ text: { text: 'a', fontfile: path_1.default.join(exports.FONT_DIR, file) } }).raw().toBuffer();
                }
                catch (err) {
                    console.warn(`[cards] Could not register font ${file}:`, err instanceof Error ? err.message : 'unknown error');
                }
            }
        })();
    }
    return registration;
}
const escapeMarkup = (t) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const widthCache = new Map();
/** Width in pixels of `text` set in the given font at `size` px (ink width, which is what line fitting needs). */
async function measureText(text, family, weight, size) {
    if (!text)
        return 0;
    const key = `${family}|${weight}|${size}|${text}`;
    const cached = widthCache.get(key);
    if (cached !== undefined)
        return cached;
    await ensureCardFonts();
    const fontfile = (0, exports.fontFileFor)(family, weight);
    const markup = `<span font_family="${family}" font_weight="${weight}">${escapeMarkup(text)}</span>`;
    const info = await (0, sharp_1.default)({ text: { text: markup, font: `${family} ${size}`, ...(fontfile ? { fontfile } : {}), dpi: 72, rgba: true } })
        .raw()
        .toBuffer({ resolveWithObject: true })
        .then((r) => r.info);
    if (widthCache.size > 5000)
        widthCache.clear();
    widthCache.set(key, info.width);
    return info.width;
}
