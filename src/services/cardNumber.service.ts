import { randomInt } from 'crypto';
import { CardNumber } from '../models/CardNumber';
import { hashToken } from '../utils/invitation.util';
import { ROTARY_DESIGN } from './cardTemplates/rotaryCard';

export const CARD_NUMBER_MAX = 99999;
export const formatCardNumber = (n: number) => `E${String(n).padStart(5, '0')}`;

/**
 * The number of one pass (E00001 to E99999): picked at random the first time, the same every time after, so a resent or downloaded
 * card matches the first one. A new QR code is a new pass and gets a new number.
 */
export async function cardNumberFor(eventId: unknown, token: string, pick: () => number = () => randomInt(1, CARD_NUMBER_MAX + 1)): Promise<string> {
  const tokenHash = hashToken(token);
  for (let attempt = 0; attempt < 50; attempt++) {
    const found = await CardNumber.findOne({ tokenHash }).lean();
    if (found) return found.number;
    try {
      return (await CardNumber.create({ eventId: eventId as never, tokenHash, number: formatCardNumber(pick()) })).number;
    } catch (e: any) {
      // the number is taken, or this pass was numbered by a request running beside this one: look again
      if (e?.code !== 11000) throw e;
    }
  }
  throw new Error('No free card number is left for this event');
}

/** The number to print on a card of `design` for the pass `token`; nothing for designs that carry none, or before there is a pass. */
export async function cardNumberOnCard(design: unknown, eventId: unknown, token: string | null): Promise<string | undefined> {
  return design === ROTARY_DESIGN && token ? cardNumberFor(eventId, token) : undefined;
}
