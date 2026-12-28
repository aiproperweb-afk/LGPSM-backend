"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const auditAction_1 = require("../middlewares/auditAction");
const zod_1 = require("zod");
const User_1 = require("../models/User");
const platformSettings_service_1 = require("../services/platformSettings.service");
const organizerErase_service_1 = require("../services/organizerErase.service");
const accountDeletion_service_1 = require("../services/accountDeletion.service");
const express_1 = require("express");
const user_controller_1 = require("../controllers/user.controller");
const authenticate_1 = require("../middlewares/authenticate");
const user_validator_1 = require("../validators/user.validator");
const userRateLimit_1 = require("../middlewares/userRateLimit");
const platformSettings_validator_1 = require("../validators/platformSettings.validator");
const authorizeRoles_1 = require("../middlewares/authorizeRoles");
const User_2 = require("../models/User");
const imageUpload_1 = require("../middlewares/imageUpload");
const rateLimiter_1 = require("../middlewares/rateLimiter");
const router = (0, express_1.Router)();
const validate = (schema) => (req, res, next) => {
    const result = schema.safeParse(req.body);
    if (!result.success) {
        return res.status(400).json({ success: false, errors: result.error.format() });
    }
    req.body = result.data;
    next();
};
// All user routes require authentication
router.use(authenticate_1.authenticate);
router.get('/profile', user_controller_1.userController.getProfile);
router.patch('/profile', validate(user_validator_1.updateProfileSchema), user_controller_1.userController.updateProfile);
router.patch('/profile/photo', rateLimiter_1.mediaUploadLimiter, imageUpload_1.uploadImage, user_controller_1.userController.updateProfilePhoto);
router.patch('/me/password', validate(user_validator_1.changePasswordSchema), (0, auditAction_1.auditAction)({ action: 'USER_PASSWORD_CHANGE', entityType: 'User' }), user_controller_1.userController.changePassword);
// Proving the mobile number, and changing the sign-in email (a code goes to the new address before anything changes)
const tenMinutes = 10 * 60 * 1000;
router.post('/me/phone/send', (0, userRateLimit_1.perUserLimit)('phone-code', { windowMs: tenMinutes, max: 5 }), user_controller_1.userController.sendPhoneCode);
router.post('/me/phone/verify', (0, userRateLimit_1.perUserLimit)('phone-verify', { windowMs: tenMinutes, max: 15 }), validate(user_validator_1.verificationCodeSchema), user_controller_1.userController.verifyPhone);
router.post('/me/email/verify/send', (0, authorizeRoles_1.authorizeRoles)(User_2.Role.ORGANIZER), (0, userRateLimit_1.perUserLimit)('email-verify-send', { windowMs: tenMinutes, max: 5 }), user_controller_1.userController.sendEmailCode);
router.post('/me/email/verify/confirm', (0, authorizeRoles_1.authorizeRoles)(User_2.Role.ORGANIZER), (0, userRateLimit_1.perUserLimit)('email-verify', { windowMs: tenMinutes, max: 15 }), validate(user_validator_1.verificationCodeSchema), (0, auditAction_1.auditAction)({ action: 'USER_EMAIL_VERIFY', entityType: 'User' }), user_controller_1.userController.verifyEmail);
router.post('/me/email', (0, authorizeRoles_1.authorizeRoles)(User_2.Role.ORGANIZER), (0, userRateLimit_1.perUserLimit)('email-change', { windowMs: tenMinutes, max: 8 }), validate(user_validator_1.changeEmailSchema), (0, auditAction_1.auditAction)({ action: 'USER_EMAIL_CHANGE_REQUEST', entityType: 'User' }), user_controller_1.userController.requestEmailChange);
router.post('/me/email/confirm', (0, authorizeRoles_1.authorizeRoles)(User_2.Role.ORGANIZER), (0, userRateLimit_1.perUserLimit)('email-change-confirm', { windowMs: tenMinutes, max: 15 }), validate(user_validator_1.verificationCodeSchema), (0, auditAction_1.auditAction)({ action: 'USER_EMAIL_CHANGE', entityType: 'User' }), user_controller_1.userController.confirmEmailChange);
// Deleting your own account: what will go, a code for accounts without a password, and the deletion itself
const ownAccount = (action) => async (req, res, next) => {
    try {
        res.json({ success: true, data: await action(req.user.userId, req.body) });
    }
    catch (e) {
        next(e);
    }
};
router.get('/me/deletion', ownAccount((userId) => accountDeletion_service_1.accountDeletionService.info(userId)));
router.post('/me/deletion/code', (0, userRateLimit_1.perUserLimit)('delete-code', { windowMs: tenMinutes, max: 5 }), ownAccount((userId) => accountDeletion_service_1.accountDeletionService.sendCode(userId)));
router.post('/me/deletion', (0, userRateLimit_1.perUserLimit)('account-delete', { windowMs: tenMinutes, max: 8 }), validate(zod_1.z.object({ password: zod_1.z.string().max(200).optional(), code: zod_1.z.string().max(12).optional() }).strict()), ownAccount((userId, body) => accountDeletion_service_1.accountDeletionService.remove(userId, body)));
// Endpoint for Admins and Organizers to list users (supports ?role=SYSTEM_USER)
router.get('/', (0, authorizeRoles_1.authorizeRoles)(User_2.Role.ADMIN, User_2.Role.ORGANIZER), user_controller_1.userController.getUsers);
// Endpoint for Admins and Organizers to create sub-users
router.post('/', (0, authorizeRoles_1.authorizeRoles)(User_2.Role.ADMIN, User_2.Role.ORGANIZER), validate(user_validator_1.createUserSchema), (0, auditAction_1.auditAction)({ action: 'USER_CREATE', entityType: 'User' }), user_controller_1.userController.createUser);
// The password set for a system user (until they choose their own), shown read-only on the Edit User window
router.get('/:id/temporary-password', (0, authorizeRoles_1.authorizeRoles)(User_2.Role.ADMIN, User_2.Role.ORGANIZER), (0, userRateLimit_1.perUserLimit)('temp-password', { windowMs: 60_000, max: 30 }), user_controller_1.userController.getTemporaryPassword);
// Endpoint for Admins and Organizers to view a single sub-user
router.get('/:id', (0, authorizeRoles_1.authorizeRoles)(User_2.Role.ADMIN, User_2.Role.ORGANIZER), user_controller_1.userController.getUserById);
// Admin: delete an organizer permanently, with everything that belongs to them. The summary is what the warning shows first.
router.get('/:id/erase-summary', (0, authorizeRoles_1.authorizeRoles)(User_2.Role.ADMIN), async (req, res, next) => {
    try {
        res.json({ success: true, data: await organizerErase_service_1.organizerEraseService.summary(String(req.params.id)) });
    }
    catch (e) {
        next(e);
    }
});
router.post('/:id/erase', (0, authorizeRoles_1.authorizeRoles)(User_2.Role.ADMIN), validate(zod_1.z.object({ confirm: zod_1.z.literal(true) }).strict()), async (req, res, next) => {
    try {
        res.json({ success: true, data: await organizerErase_service_1.organizerEraseService.erase(req.user.userId, String(req.params.id)) });
    }
    catch (e) {
        next(e);
    }
});
// Endpoint for Admins and Organizers to delete sub-users
router.delete('/:id', (0, authorizeRoles_1.authorizeRoles)(User_2.Role.ADMIN, User_2.Role.ORGANIZER), (0, auditAction_1.auditAction)({ action: 'USER_DELETE', entityType: 'User', entityParam: 'id', critical: true }), user_controller_1.userController.deleteUser);
// Endpoint for Admins and Organizers to update sub-users
router.patch('/:id', (0, authorizeRoles_1.authorizeRoles)(User_2.Role.ADMIN, User_2.Role.ORGANIZER), validate(user_validator_1.updateUserSchema), (0, auditAction_1.auditAction)({ action: 'USER_UPDATE', entityType: 'User', entityParam: 'id' }), user_controller_1.userController.updateUser);
// The per-invitee rate for one organizer: their own rate when an administrator set one, otherwise the platform rate
router.get('/:id/rate', (0, authorizeRoles_1.authorizeRoles)(User_2.Role.ADMIN), async (req, res, next) => {
    try {
        res.json({ success: true, data: await platformSettings_service_1.platformSettingsService.rateForOrganizer(req.params.id) });
    }
    catch (e) {
        next(e);
    }
});
router.put('/:id/rate', (0, authorizeRoles_1.authorizeRoles)(User_2.Role.ADMIN), validate(zod_1.z.union([
    // this organizer's own price per channel (null: back to the platform's prices)
    zod_1.z.object({ channelRates: platformSettings_validator_1.channelRatesSchema.nullable() }).strict(),
    // the single special price an earlier admin screen sends: WhatsApp, both and cards
    zod_1.z.object({ ratePerInvitee: zod_1.z.number().finite().min(0, 'Rate cannot be negative').max(20, 'The rate can be at most 20').nullable() }).strict()
])), (0, auditAction_1.auditAction)({ action: 'ORGANIZER_RATE_SET', entityType: 'User', entityParam: 'id' }), async (req, res, next) => {
    try {
        const target = await User_1.User.findOne({ _id: req.params.id, role: User_2.Role.ORGANIZER }).select('_id').lean();
        if (!target)
            return res.status(404).json({ success: false, message: 'Organizer not found' });
        res.json({ success: true, data: 'channelRates' in req.body
                ? await platformSettings_service_1.platformSettingsService.setOrganizerChannelRates(String(req.params.id), req.body.channelRates)
                : await platformSettings_service_1.platformSettingsService.setOrganizerRate(req.user.userId, String(req.params.id), req.body.ratePerInvitee) });
    }
    catch (e) {
        next(e);
    }
});
// Admin/organizer view of a staff member's event/session assignments
// (organizers only ever see assignments scoped to their own events; see service)
router.get('/:id/assignments', (0, authorizeRoles_1.authorizeRoles)(User_2.Role.ADMIN, User_2.Role.ORGANIZER), user_controller_1.userController.getUserAssignments);
exports.default = router;
