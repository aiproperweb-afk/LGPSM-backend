/**
 * A guest needs an email or a mobile number, because that is where the invitation is sent. A print-only event sends nothing (its
 * cards are downloaded), so there both are optional. Every other type keeps the rule.
 */
export const contactOptional = (event: { invitationType?: string | null } | null | undefined): boolean => event?.invitationType === 'PRINT';

export const CONTACT_REQUIRED = 'Either email or mobile must be provided';

const plain = (v: unknown) => String(v ?? '').trim().replace(/\s+/g, ' ').toLowerCase();

interface GuestLike { name?: string; email?: string; mobile?: string; companyName?: string; company?: string; professionalIdentity?: string; secondaryIdentity?: string; foodType?: string; guestCount?: number }

export const hasNoContact = (g: GuestLike): boolean => !plain(g.email) && !plain(g.mobile);

/** Mongo filter for the guests with neither an email nor a mobile number */
export const NO_CONTACT_FILTER = { $and: [{ email: { $in: [null, ''] } }, { mobile: { $in: [null, ''] } }] };

const details = (g: GuestLike) => [plain(g.companyName || g.company), plain(g.professionalIdentity), plain(g.secondaryIdentity)];

/**
 * Guests with no email or mobile can only be recognised by name and by the details printed on their card. This finds the one a new entry
 * stands for, so uploading a sheet again updates the guests instead of adding (and charging for) them twice. Two people who share a name stay
 * two guests: a different company or identity never matches, and `taken` guests (already matched to another row) are passed over.
 */
export class NameOnlyGuests<T extends GuestLike> {
  private byName = new Map<string, T[]>();

  constructor(guests: T[]) {
    for (const g of guests) {
      if (!hasNoContact(g)) continue;
      const key = plain(g.name);
      const same = this.byName.get(key);
      if (same) same.push(g);
      else this.byName.set(key, [g]);
    }
  }

  find(entry: GuestLike, taken: (guest: T) => boolean = () => false): T | null {
    const wanted = details(entry);
    let best: T | null = null;
    let bestScore = -1;
    for (const g of this.byName.get(plain(entry.name)) || []) {
      if (taken(g)) continue;
      const have = details(g);
      if (wanted.some((w, i) => w && have[i] && w !== have[i])) continue;
      // the closest one first, so guests who share a name each find their own row again
      const score = wanted.filter((w, i) => w === have[i]).length * 4 + (plain(entry.foodType) === plain(g.foodType) ? 2 : 0) + ((entry.guestCount || 1) === (g.guestCount || 1) ? 1 : 0);
      if (score > bestScore) { best = g; bestScore = score; }
    }
    return best;
  }
}
