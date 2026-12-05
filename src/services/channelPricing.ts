// Per-channel pricing (decided 2026-12-03/05): nothing is free. Email, WhatsApp, both together and a printed card each have a price per
// guest (before GST). A guest costs the price of everything they have actually received: the invitation (Email, WhatsApp, or the "both"
// price once they have had both) plus the card. So adding the other channel later costs only the difference up to "both", and sending
// again on a channel already received costs nothing. Money is handled in paise so that sums never drift.

export interface ChannelRates {
  email: number;
  whatsapp: number;
  /** Email and WhatsApp together */
  all: number;
  card: number;
}

export type BillPurpose = 'EMAIL' | 'WHATSAPP' | 'BOTH' | 'CARDS';

/** What a guest has received (or is about to) */
export interface Got { e: boolean; w: boolean; c: boolean }

export const DEFAULT_CHANNEL_RATES: ChannelRates = { email: 3, whatsapp: 4, all: 5, card: 3 };
export const RATE_KEYS: (keyof ChannelRates)[] = ['email', 'whatsapp', 'all', 'card'];

export const nothing = (): Got => ({ e: false, w: false, c: false });
export const paise = (rupees: number): number => Math.round(rupees * 100);

const invitationPaise = (g: Got, r: ChannelRates): number =>
  g.e && g.w ? paise(Math.max(r.all, r.email, r.whatsapp)) : g.e ? paise(r.email) : g.w ? paise(r.whatsapp) : 0;

export const valueOf = (g: Got, r: ChannelRates): number => invitationPaise(g, r) + (g.c ? paise(r.card) : 0);

/** What would be added by sending this purpose to a guest with these contacts */
export function wantedBy(purpose: BillPurpose, contact: { email: boolean; mobile: boolean }, whatsappReady: boolean): Got {
  return {
    e: (purpose === 'EMAIL' || purpose === 'BOTH') && contact.email,
    w: (purpose === 'WHATSAPP' || purpose === 'BOTH') && contact.mobile && whatsappReady,
    c: purpose === 'CARDS'
  };
}

export const union = (a: Got, b: Got): Got => ({ e: a.e || b.e, w: a.w || b.w, c: a.c || b.c });

export interface BillLine { label: string; count: number; rate: number; amount: number }

export interface ChannelPlan {
  /** guests for whom something new would be charged */
  selected: number;
  /** of those, the ones still to pay for after money already paid is used up */
  invitees: number;
  /** before GST, in paise: the full price of what is asked, the part already paid for, and what is left */
  gross: number;
  creditApplied: number;
  billable: number;
  lines: BillLine[];
}

/** The charge for taking each guest from what they have (`have`) to what is asked (`want`), after using `credit` paise already paid */
export function planCharge(guests: { have: Got; want: Got }[], rates: ChannelRates, credit: number): ChannelPlan {
  const lines = new Map<string, BillLine>();
  const add = (label: string, each: number) => {
    if (each <= 0) return;
    const key = `${label}|${each}`;
    const line = lines.get(key) || { label, count: 0, rate: each / 100, amount: 0 };
    line.count += 1;
    line.amount = (paise(line.amount) + each) / 100;
    lines.set(key, line);
  };
  let left = Math.max(0, credit);
  let selected = 0, invitees = 0, gross = 0, billable = 0;
  for (const { have, want } of guests) {
    const after = union(have, want);
    const invitation = invitationPaise(after, rates) - invitationPaise(have, rates);
    const card = after.c && !have.c ? paise(rates.card) : 0;
    add((have.e || have.w) && after.e && after.w ? 'Upgrade to Email + WhatsApp' : after.e && after.w ? 'Email + WhatsApp' : after.e ? 'Email' : 'WhatsApp', invitation);
    add('Printed card', card);
    const delta = invitation + card;
    if (delta <= 0) continue;
    selected += 1;
    gross += delta;
    const used = Math.min(left, delta);
    left -= used;
    if (delta - used > 0) { invitees += 1; billable += delta - used; }
  }
  return { selected, invitees, gross, creditApplied: gross - billable, billable, lines: [...lines.values()] };
}

/** How many guests are not (fully) covered by `covered` paise: what "N guests still to pay for" means */
export function unpaidGuests(received: Got[], rates: ChannelRates, covered: number): number {
  let left = covered, count = 0;
  for (const g of received) {
    const value = valueOf(g, rates);
    if (value <= left) left -= value;
    else { left = 0; count += 1; }
  }
  return count;
}

/** The problem with a set of rates, or null: "both" must cost more than either channel alone */
export function ratesProblem(r: ChannelRates): string | null {
  if (RATE_KEYS.some((k) => !Number.isFinite(r[k]) || r[k] < 0 || r[k] > 20)) return 'Each rate must be between 0 and 20';
  const free = r.email === 0 && r.whatsapp === 0 && r.all === 0;
  if (!free && (r.all <= r.email || r.all <= r.whatsapp)) return 'The Email + WhatsApp rate must be higher than the Email rate and the WhatsApp rate';
  return null;
}
