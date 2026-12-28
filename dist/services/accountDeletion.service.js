"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.accountDeletionService = void 0;
const User_1 = require("../models/User");
const RefreshToken_1 = require("../models/RefreshToken");
const Notification_1 = require("../models/Notification");
const SystemUserAssignment_1 = require("../models/SystemUserAssignment");
const email_provider_1 = require("../utils/email.provider");
const html_1 = require("../utils/html");
const password_1 = require("../utils/password");
const verificationCode_service_1 = require("./verificationCode.service");
const organizerErase_service_1 = require("./organizerErase.service");
const mediaStorage_1 = require("./mediaStorage");
const alert_service_1 = require("./alert.service");
const auditLog_service_1 = require("./auditLog.service");
// "Delete my account", asked for by the person themselves (the app stores require it). An organizer's account goes with everything that
// belongs to it, except the payment and invoice records accounting has to keep. A system user's personal details are removed and the
// check-ins they made stay with the organizer's event. An administrator is removed by another administrator.
const codeKey = (userId) => `delete-account:${String(userId)}`;
async function me(userId) {
    const user = await User_1.User.findById(userId);
    if (!user || user.isActive === false)
        throw { statusCode: 404, message: 'Account not found' };
    if (user.role === User_1.Role.ADMIN)
        throw { statusCode: 403, message: 'An administrator account can only be removed by another administrator.' };
    return user;
}
/** An account that only ever signs in with Google has no password to ask for: it gets a code by email instead */
const usesPassword = (user) => !!user.passwordHash && user.authProvider !== User_1.AuthProvider.GOOGLE;
exports.accountDeletionService = {
    /** What the person is told before they confirm */
    async info(userId) {
        const user = await me(userId);
        const base = { email: user.email, confirmWith: usesPassword(user) ? 'password' : 'code' };
        if (user.role !== User_1.Role.ORGANIZER)
            return base;
        const { events, openEvents, invitees, systemUsers, templates, amountDue, currency } = await organizerErase_service_1.organizerEraseService.summary(userId);
        // staff who already deleted their own account are anonymous leftovers, not people the organizer would lose
        const gone = await User_1.User.countDocuments({ role: User_1.Role.SYSTEM_USER, createdBy: userId, email: /@deleted\.invalid$/ });
        return { ...base, events, openEvents, invitees, systemUsers: Math.max(0, systemUsers - gone), templates, amountDue, currency };
    },
    async sendCode(userId) {
        const user = await me(userId);
        await verificationCode_service_1.verificationCodeService.issue(codeKey(userId), user.email, async (code) => {
            try {
                await (0, email_provider_1.sendEmail)(user.email, 'Confirm deleting your account', `<p>Hello ${(0, html_1.escapeHtml)(user.fullName)},</p><p>Use this code to delete your EventQRapp account. It expires in 10 minutes.</p><p style="font-size:28px;font-weight:700;letter-spacing:8px">${code}</p><p>If you did not ask for this, ignore this email and nothing will change.</p>`);
            }
            catch (error) {
                console.error('Account deletion code could not be sent:', error.message);
                throw { statusCode: 503, exposeMessage: true, message: 'Unable to send the email. Please try again later.' };
            }
        });
        return { sentTo: user.email };
    },
    async remove(userId, proof) {
        const user = await me(userId);
        if (usesPassword(user)) {
            // 400, not 401: the person is signed in, only what they typed is wrong
            if (!proof.password || !(await (0, password_1.verifyPassword)(proof.password, user.passwordHash)))
                throw { statusCode: 400, message: 'The password is not correct.' };
        }
        else {
            if (!proof.code)
                throw { statusCode: 400, message: 'Enter the code we emailed to you.' };
            await verificationCode_service_1.verificationCodeService.consume(codeKey(userId), proof.code);
        }
        if (user.role === User_1.Role.ORGANIZER) {
            const { amountDue, currency } = await organizerErase_service_1.organizerEraseService.summary(userId);
            if (amountDue > 0)
                throw { statusCode: 409, code: 'AMOUNT_DUE', message: `Please pay the amount due (${currency} ${amountDue}) before deleting your account.` };
            await organizerErase_service_1.organizerEraseService.erase(userId, userId, { selfService: true });
        }
        else {
            await removeSystemUser(user);
        }
        return { deleted: true };
    }
};
async function removeSystemUser(user) {
    const id = user._id;
    // their earlier, already removed rows with the same address hold the same personal details
    const rows = [id, ...(await User_1.User.find({ role: User_1.Role.SYSTEM_USER, isActive: false, email: user.email }).distinct('_id'))];
    for (const rowId of rows) {
        await User_1.User.updateOne({ _id: rowId }, { $set: { fullName: 'Deleted user', email: `deleted-${rowId}@deleted.invalid`, isActive: false }, $unset: { phone: 1, passwordHash: 1, tempPasswordCipher: 1, profile: 1, googleId: 1 } });
    }
    await Promise.all([
        SystemUserAssignment_1.SystemUserAssignment.deleteMany({ userId: { $in: rows } }),
        RefreshToken_1.RefreshToken.deleteMany({ userId: { $in: rows } }),
        Notification_1.Notification.deleteMany({ userId: { $in: rows } })
    ]);
    await (0, mediaStorage_1.deleteMedia)({ ownerId: id });
    await auditLog_service_1.auditLogService.record({
        actorId: String(id), actorRole: User_1.Role.SYSTEM_USER, entityType: 'User', entityId: String(id), action: 'ACCOUNT_DELETED', description: 'A system user deleted their own account'
    });
    if (user.createdBy) {
        await alert_service_1.alertService.notifyUser(user.createdBy, { type: 'SYSTEM', title: 'A system user deleted their account', message: 'One of your system users deleted their account. Check who is assigned to your events.' });
    }
}
