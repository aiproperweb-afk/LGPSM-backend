import os from 'os';
import { createSlots } from './importSlots';

/**
 * Cards drawn at the same moment, everywhere in this server: one for each processor, and never all four of the runtime's worker threads, so
 * a send to a thousand guests (or somebody refreshing a card over and over) leaves room for a check-in at the door. The rest wait their turn;
 * a card somebody is looking at goes before the ones being drawn for a large send.
 */
const drawers = Math.min(Math.max(Number(process.env.CARD_DRAWERS) || os.availableParallelism(), 1), 3);
const slots = createSlots(drawers, 60_000);
export const drawCard = <T>(draw: () => Promise<T>, forLargeSend = false): Promise<T> => slots.run(forLargeSend ? 2 : 1, draw);
