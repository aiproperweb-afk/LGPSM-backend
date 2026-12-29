import sharp from 'sharp';

/**
 * A design's artwork, already at the size the card is drawn at and unpacked. It is the same for every guest, so it is prepared once and
 * reused: resizing and unpacking it again for each card was most of the work of drawing one, and a send draws hundreds.
 */
export interface Artwork {
  data: Buffer;
  raw: { width: number; height: number; channels: 1 | 2 | 3 | 4 };
}

// an unpacked artwork is a few MB, so only the most recently used ones are kept (one event uses one)
const KEPT = 6;
const ready = new Map<string, Promise<Artwork>>();

export function artwork(key: string, source: () => Buffer | string, size?: { width: number; height: number }): Promise<Artwork> {
  const id = size ? `${key}@${size.width}x${size.height}` : key;
  let made = ready.get(id);
  if (made) ready.delete(id); // put back below as the most recent
  else {
    made = (async () => {
      const image = sharp(source());
      const { data, info } = await (size ? image.resize(size.width, size.height, { fit: 'fill', kernel: 'lanczos3' }) : image).toColourspace('srgb').raw().toBuffer({ resolveWithObject: true });
      return { data, raw: { width: info.width, height: info.height, channels: info.channels as Artwork['raw']['channels'] } };
    })();
    // a failed read is not remembered
    made.catch(() => { if (ready.get(id) === made) ready.delete(id); });
  }
  ready.set(id, made);
  while (ready.size > KEPT) ready.delete(ready.keys().next().value!);
  return made;
}

/** A fresh image to draw a card's details on */
export const onArtwork = (art: Artwork) => sharp(art.data, { raw: art.raw });
