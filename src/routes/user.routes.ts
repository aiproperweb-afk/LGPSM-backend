import { auditAction } from '../middlewares/auditAction';
import { z } from 'zod';
import { User } from '../models/User';
import { platformSettingsService } from '../services/platformSettings.service';
import { organizerEraseService } from '../services/organizerErase.service';
import { accountDeletionService } from '../services/accountDeletion.service';
import { Router } from 'express';
import { userController } from '../controllers/user.controller';
import { authenticate } from '../middlewares/authenticate';
import { updateProfileSchema, createUserSchema, updateUserSchema, changePasswordSchema, changeEmailSchema, verificationCodeSchema } from '../validators/user.validator';
import { perUserLimit } from '../middlewares/userRateLimit';
import { channelRatesSchema } from '../validators/platformSettings.validator';
import { Request, Response, NextFunction } from 'express';
import { authorizeRoles } from '../middlewares/authorizeRoles';
import { Role } from '../models/User';
import { uploadImage } from '../middlewares/imageUpload';
import { mediaUploadLimiter } from '../middlewares/rateLimiter';

const router = Router();

const validate = (schema: any) => (req: Request, res: Response, next: NextFunction) => {
  const result = schema.safeParse(req.body);
  if (!result.success) {
    return res.status(400).json({ success: false, errors: result.error.format() });
  }
  req.body = result.data;
  next();
};

// All user routes require authentication
router.use(authenticate);

router.get('/profile', userController.getProfile);
router.patch('/profile', validate(updateProfileSchema), userController.updateProfile);
router.patch('/profile/photo', mediaUploadLimiter, uploadImage, userController.updateProfilePhoto);
router.patch('/me/password', validate(changePasswordSchema), auditAction({ action: 'USER_PASSWORD_CHANGE', entityType: 'User' }), userController.changePassword);

// Proving the mobile number, and changing the sign-in email (a code goes to the new address before anything changes)
const tenMinutes = 10 * 60 * 1000;
router.post('/me/phone/send', perUserLimit('phone-code', { windowMs: tenMinutes, max: 5 }), userController.sendPhoneCode);
router.post('/me/phone/verify', perUserLimit('phone-verify', { windowMs: tenMinutes, max: 15 }), validate(verificationCodeSchema), userController.verifyPhone);
router.post('/me/email/verify/send', authorizeRoles(Role.ORGANIZER), perUserLimit('email-verify-send', { windowMs: tenMinutes, max: 5 }), userController.sendEmailCode);
router.post('/me/email/verify/confirm', authorizeRoles(Role.ORGANIZER), perUserLimit('email-verify', { windowMs: tenMinutes, max: 15 }), validate(verificationCodeSchema), auditAction({ action: 'USER_EMAIL_VERIFY', entityType: 'User' }), userController.verifyEmail);
router.post('/me/email', authorizeRoles(Role.ORGANIZER), perUserLimit('email-change', { windowMs: tenMinutes, max: 8 }), validate(changeEmailSchema), auditAction({ action: 'USER_EMAIL_CHANGE_REQUEST', entityType: 'User' }), userController.requestEmailChange);
router.post('/me/email/confirm', authorizeRoles(Role.ORGANIZER), perUserLimit('email-change-confirm', { windowMs: tenMinutes, max: 15 }), validate(verificationCodeSchema), auditAction({ action: 'USER_EMAIL_CHANGE', entityType: 'User' }), userController.confirmEmailChange);

// Deleting your own account: what will go, a code for accounts without a password, and the deletion itself
const ownAccount = (action: (userId: string, body: any) => Promise<unknown>) => async (req: Request, res: Response, next: NextFunction) => {
  try { res.json({ success: true, data: await action((req as any).user.userId, req.body) }); } catch (e) { next(e); }
};
router.get('/me/deletion', ownAccount((userId) => accountDeletionService.info(userId)));
router.post('/me/deletion/code', perUserLimit('delete-code', { windowMs: tenMinutes, max: 5 }), ownAccount((userId) => accountDeletionService.sendCode(userId)));
router.post(
  '/me/deletion',
  perUserLimit('account-delete', { windowMs: tenMinutes, max: 8 }),
  validate(z.object({ password: z.string().max(200).optional(), code: z.string().max(12).optional() }).strict()),
  ownAccount((userId, body) => accountDeletionService.remove(userId, body))
);

// Endpoint for Admins and Organizers to list users (supports ?role=SYSTEM_USER)
router.get(
  '/',
  authorizeRoles(Role.ADMIN, Role.ORGANIZER),
  userController.getUsers
);

// Endpoint for Admins and Organizers to create sub-users
router.post(
  '/', 
  authorizeRoles(Role.ADMIN, Role.ORGANIZER), 
  validate(createUserSchema), 
  auditAction({ action: 'USER_CREATE', entityType: 'User' }),
  userController.createUser
);

// The password set for a system user (until they choose their own), shown read-only on the Edit User window
router.get(
  '/:id/temporary-password',
  authorizeRoles(Role.ADMIN, Role.ORGANIZER),
  perUserLimit('temp-password', { windowMs: 60_000, max: 30 }),
  userController.getTemporaryPassword
);

// Endpoint for Admins and Organizers to view a single sub-user
router.get(
  '/:id',
  authorizeRoles(Role.ADMIN, Role.ORGANIZER),
  userController.getUserById
);

// Admin: delete an organizer permanently, with everything that belongs to them. The summary is what the warning shows first.
router.get('/:id/erase-summary', authorizeRoles(Role.ADMIN), async (req, res, next) => {
  try { res.json({ success: true, data: await organizerEraseService.summary(String(req.params.id)) }); } catch (e) { next(e); }
});
router.post(
  '/:id/erase',
  authorizeRoles(Role.ADMIN),
  validate(z.object({ confirm: z.literal(true) }).strict()),
  async (req, res, next) => {
    try { res.json({ success: true, data: await organizerEraseService.erase((req as any).user.userId, String(req.params.id)) }); } catch (e) { next(e); }
  }
);

// Endpoint for Admins and Organizers to delete sub-users
router.delete(
  '/:id',
  authorizeRoles(Role.ADMIN, Role.ORGANIZER),
  auditAction({ action: 'USER_DELETE', entityType: 'User', entityParam: 'id', critical: true }),
  userController.deleteUser
);

// Endpoint for Admins and Organizers to update sub-users
router.patch(
  '/:id',
  authorizeRoles(Role.ADMIN, Role.ORGANIZER),
  validate(updateUserSchema),
  auditAction({ action: 'USER_UPDATE', entityType: 'User', entityParam: 'id' }),
  userController.updateUser
);

// The per-invitee rate for one organizer: their own rate when an administrator set one, otherwise the platform rate
router.get('/:id/rate', authorizeRoles(Role.ADMIN), async (req, res, next) => {
  try {
    res.json({ success: true, data: await platformSettingsService.rateForOrganizer(req.params.id) });
  } catch (e) { next(e); }
});
router.put(
  '/:id/rate',
  authorizeRoles(Role.ADMIN),
  validate(z.union([
    // this organizer's own price per channel (null: back to the platform's prices)
    z.object({ channelRates: channelRatesSchema.nullable() }).strict(),
    // the single special price an earlier admin screen sends: WhatsApp, both and cards
    z.object({ ratePerInvitee: z.number().finite().min(0, 'Rate cannot be negative').max(20, 'The rate can be at most 20').nullable() }).strict()
  ])),
  auditAction({ action: 'ORGANIZER_RATE_SET', entityType: 'User', entityParam: 'id' }),
  async (req, res, next) => {
    try {
      const target = await User.findOne({ _id: req.params.id, role: Role.ORGANIZER }).select('_id').lean();
      if (!target) return res.status(404).json({ success: false, message: 'Organizer not found' });
      res.json({ success: true, data: 'channelRates' in req.body
        ? await platformSettingsService.setOrganizerChannelRates(String(req.params.id), req.body.channelRates)
        : await platformSettingsService.setOrganizerRate((req as any).user.userId, String(req.params.id), req.body.ratePerInvitee) });
    } catch (e) { next(e); }
  }
);

// Admin/organizer view of a staff member's event/session assignments
// (organizers only ever see assignments scoped to their own events; see service)
router.get(
  '/:id/assignments',
  authorizeRoles(Role.ADMIN, Role.ORGANIZER),
  userController.getUserAssignments
);

export default router;
