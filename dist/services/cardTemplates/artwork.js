"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.onArtwork = void 0;
exports.artwork = artwork;
const sharp_1 = __importDefault(require("sharp"));
// an unpacked artwork is a few MB, so only the most recently used ones are kept (one event uses one)
const KEPT = 6;
const ready = new Map();
function artwork(key, source, size) {
    const id = size ? `${key}@${size.width}x${size.height}` : key;
    let made = ready.get(id);
    if (made)
        ready.delete(id); // put back below as the most recent
    else {
        made = (async () => {
            const image = (0, sharp_1.default)(source());
            const { data, info } = await (size ? image.resize(size.width, size.height, { fit: 'fill', kernel: 'lanczos3' }) : image).toColourspace('srgb').raw().toBuffer({ resolveWithObject: true });
            return { data, raw: { width: info.width, height: info.height, channels: info.channels } };
        })();
        // a failed read is not remembered
        made.catch(() => { if (ready.get(id) === made)
            ready.delete(id); });
    }
    ready.set(id, made);
    while (ready.size > KEPT)
        ready.delete(ready.keys().next().value);
    return made;
}
/** A fresh image to draw a card's details on */
const onArtwork = (art) => (0, sharp_1.default)(art.data, { raw: art.raw });
exports.onArtwork = onArtwork;
