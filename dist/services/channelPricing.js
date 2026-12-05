"use strict";
// Per-channel pricing (decided 2026-12-03/05): nothing is free. Email, WhatsApp, both together and a printed card each have a price per
// guest (before GST). A guest costs the price of everything they have actually received: the invitation (Email, WhatsApp, or the "both"
// price once they have had both) plus the card. So adding the other channel later costs only the difference up to "both", and sending
// again on a channel already received costs nothing. Money is handled in paise so that sums never drift.
Object.defineProperty(exports, "__esModule", { value: true });
exports.union = exports.valueOf = exports.paise = exports.nothing = exports.RATE_KEYS = exports.DEFAULT_CHANNEL_RATES = void 0;
exports.wantedBy = wantedBy;
exports.planCharge = planCharge;
exports.unpaidGuests = unpaidGuests;
exports.ratesProblem = ratesProblem;
exports.DEFAULT_CHANNEL_RATES = { email: 3, whatsapp: 4, all: 5, card: 3 };
exports.RATE_KEYS = ['email', 'whatsapp', 'all', 'card'];
const nothing = () => ({ e: false, w: false, c: false });
exports.nothing = nothing;
const paise = (rupees) => Math.round(rupees * 100);
exports.paise = paise;
const invitationPaise = (g, r) => g.e && g.w ? (0, exports.paise)(Math.max(r.all, r.email, r.whatsapp)) : g.e ? (0, exports.paise)(r.email) : g.w ? (0, exports.paise)(r.whatsapp) : 0;
const valueOf = (g, r) => invitationPaise(g, r) + (g.c ? (0, exports.paise)(r.card) : 0);
exports.valueOf = valueOf;
/** What would be added by sending this purpose to a guest with these contacts */
function wantedBy(purpose, contact, whatsappReady) {
    return {
        e: (purpose === 'EMAIL' || purpose === 'BOTH') && contact.email,
        w: (purpose === 'WHATSAPP' || purpose === 'BOTH') && contact.mobile && whatsappReady,
        c: purpose === 'CARDS'
    };
}
const union = (a, b) => ({ e: a.e || b.e, w: a.w || b.w, c: a.c || b.c });
exports.union = union;
/** The charge for taking each guest from what they have (`have`) to what is asked (`want`), after using `credit` paise already paid */
function planCharge(guests, rates, credit) {
    const lines = new Map();
    const add = (label, each) => {
        if (each <= 0)
            return;
        const key = `${label}|${each}`;
        const line = lines.get(key) || { label, count: 0, rate: each / 100, amount: 0 };
        line.count += 1;
        line.amount = ((0, exports.paise)(line.amount) + each) / 100;
        lines.set(key, line);
    };
    let left = Math.max(0, credit);
    let selected = 0, invitees = 0, gross = 0, billable = 0;
    for (const { have, want } of guests) {
        const after = (0, exports.union)(have, want);
        const invitation = invitationPaise(after, rates) - invitationPaise(have, rates);
        const card = after.c && !have.c ? (0, exports.paise)(rates.card) : 0;
        add((have.e || have.w) && after.e && after.w ? 'Upgrade to Email + WhatsApp' : after.e && after.w ? 'Email + WhatsApp' : after.e ? 'Email' : 'WhatsApp', invitation);
        add('Printed card', card);
        const delta = invitation + card;
        if (delta <= 0)
            continue;
        selected += 1;
        gross += delta;
        const used = Math.min(left, delta);
        left -= used;
        if (delta - used > 0) {
            invitees += 1;
            billable += delta - used;
        }
    }
    return { selected, invitees, gross, creditApplied: gross - billable, billable, lines: [...lines.values()] };
}
/** How many guests are not (fully) covered by `covered` paise: what "N guests still to pay for" means */
function unpaidGuests(received, rates, covered) {
    let left = covered, count = 0;
    for (const g of received) {
        const value = (0, exports.valueOf)(g, rates);
        if (value <= left)
            left -= value;
        else {
            left = 0;
            count += 1;
        }
    }
    return count;
}
/** The problem with a set of rates, or null: "both" must cost more than either channel alone */
function ratesProblem(r) {
    if (exports.RATE_KEYS.some((k) => !Number.isFinite(r[k]) || r[k] < 0 || r[k] > 20))
        return 'Each rate must be between 0 and 20';
    const free = r.email === 0 && r.whatsapp === 0 && r.all === 0;
    if (!free && (r.all <= r.email || r.all <= r.whatsapp))
        return 'The Email + WhatsApp rate must be higher than the Email rate and the WhatsApp rate';
    return null;
}
