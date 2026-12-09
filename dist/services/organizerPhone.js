"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.ORGANIZER_PHONE_IN_USE = void 0;
exports.assertOrganizerPhoneFree = assertOrganizerPhoneFree;
const User_1 = require("../models/User");
const whatsapp_service_1 = require("./whatsapp.service");
exports.ORGANIZER_PHONE_IN_USE = 'Another organizer account already uses this mobile number. Use a different number.';
/**
 * One mobile number belongs to one organizer account. A sign-up still waiting for its email code is not an account yet (it is replaced
 * by the next sign-up), so it does not hold the number. System users may still share numbers: only organizers are checked.
 */
async function assertOrganizerPhoneFree(rawPhone, exceptUserId, exceptEmail) {
    const phone = rawPhone ? (0, whatsapp_service_1.normalizePhoneNumber)(rawPhone) : '';
    if (!phone)
        return;
    const holders = await User_1.User.find({ phone, role: User_1.Role.ORGANIZER }).select('_id email isEmailVerified adminCreated').lean();
    const real = holders.filter((u) => {
        if (exceptUserId && String(u._id) === String(exceptUserId))
            return false;
        if (exceptEmail && String(u.email).toLowerCase() === exceptEmail.toLowerCase())
            return false;
        return u.isEmailVerified !== false || !!u.adminCreated;
    });
    if (real.length)
        throw { statusCode: 400, code: 'ORGANIZER_PHONE_IN_USE', message: exports.ORGANIZER_PHONE_IN_USE };
}
