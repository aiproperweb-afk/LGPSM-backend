"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.NameOnlyGuests = exports.NO_CONTACT_FILTER = exports.hasNoContact = exports.CONTACT_REQUIRED = exports.contactOptional = void 0;
/**
 * A guest needs an email or a mobile number, because that is where the invitation is sent. A print-only event sends nothing (its
 * cards are downloaded), so there both are optional. Every other type keeps the rule.
 */
const contactOptional = (event) => event?.invitationType === 'PRINT';
exports.contactOptional = contactOptional;
exports.CONTACT_REQUIRED = 'Either email or mobile must be provided';
const plain = (v) => String(v ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
const hasNoContact = (g) => !plain(g.email) && !plain(g.mobile);
exports.hasNoContact = hasNoContact;
/** Mongo filter for the guests with neither an email nor a mobile number */
exports.NO_CONTACT_FILTER = { $and: [{ email: { $in: [null, ''] } }, { mobile: { $in: [null, ''] } }] };
const details = (g) => [plain(g.companyName || g.company), plain(g.professionalIdentity), plain(g.secondaryIdentity)];
/**
 * Guests with no email or mobile can only be recognised by name and by the details printed on their card. This finds the one a new entry
 * stands for, so uploading a sheet again updates the guests instead of adding (and charging for) them twice. Two people who share a name stay
 * two guests: a different company or identity never matches, and `taken` guests (already matched to another row) are passed over.
 */
class NameOnlyGuests {
    byName = new Map();
    constructor(guests) {
        for (const g of guests) {
            if (!(0, exports.hasNoContact)(g))
                continue;
            const key = plain(g.name);
            const same = this.byName.get(key);
            if (same)
                same.push(g);
            else
                this.byName.set(key, [g]);
        }
    }
    find(entry, taken = () => false) {
        const wanted = details(entry);
        let best = null;
        let bestScore = -1;
        for (const g of this.byName.get(plain(entry.name)) || []) {
            if (taken(g))
                continue;
            const have = details(g);
            if (wanted.some((w, i) => w && have[i] && w !== have[i]))
                continue;
            // the closest one first, so guests who share a name each find their own row again
            const score = wanted.filter((w, i) => w === have[i]).length * 4 + (plain(entry.foodType) === plain(g.foodType) ? 2 : 0) + ((entry.guestCount || 1) === (g.guestCount || 1) ? 1 : 0);
            if (score > bestScore) {
                best = g;
                bestScore = score;
            }
        }
        return best;
    }
}
exports.NameOnlyGuests = NameOnlyGuests;
