import { Role, User } from '../models/User';
import { normalizePhoneNumber } from './whatsapp.service';

export const ORGANIZER_PHONE_IN_USE = 'Another organizer account already uses this mobile number. Use a different number.';

/**
 * One mobile number belongs to one organizer account. A sign-up still waiting for its email code is not an account yet (it is replaced
 * by the next sign-up), so it does not hold the number. System users may still share numbers: only organizers are checked.
 */
export async function assertOrganizerPhoneFree(rawPhone: string | undefined | null, exceptUserId?: string, exceptEmail?: string): Promise<void> {
  const phone = rawPhone ? normalizePhoneNumber(rawPhone) : '';
  if (!phone) return;
  const holders: any[] = await User.find({ phone, role: Role.ORGANIZER }).select('_id email isEmailVerified adminCreated').lean();
  const real = holders.filter((u) => {
    if (exceptUserId && String(u._id) === String(exceptUserId)) return false;
    if (exceptEmail && String(u.email).toLowerCase() === exceptEmail.toLowerCase()) return false;
    return u.isEmailVerified !== false || !!u.adminCreated;
  });
  if (real.length) throw { statusCode: 400, code: 'ORGANIZER_PHONE_IN_USE', message: ORGANIZER_PHONE_IN_USE };
}
