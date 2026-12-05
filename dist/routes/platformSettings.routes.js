"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = require("express");
const authenticate_1 = require("../middlewares/authenticate");
const authorizeRoles_1 = require("../middlewares/authorizeRoles");
const User_1 = require("../models/User");
const platformSettings_controller_1 = require("../controllers/platformSettings.controller");
const platformSettings_service_1 = require("../services/platformSettings.service");
const platformSettings_validator_1 = require("../validators/platformSettings.validator");
const validate = (schema) => (req, res, next) => {
    const result = schema.safeParse(req.body);
    if (!result.success) {
        return res.status(400).json({ success: false, message: result.error.issues[0]?.message || 'Invalid input data' });
    }
    req.body = result.data;
    next();
};
const router = (0, express_1.Router)();
// the platform's prices and GST, for the public pricing section: nothing about any account
router.get('/public-pricing', async (_req, res, next) => {
    try {
        const p = await platformSettings_service_1.platformSettingsService.getPricing();
        res.status(200).json({ success: true, data: { channelRates: p.channelRates, gstPercent: p.gstPercent, currency: p.currency } });
    }
    catch (error) {
        next(error);
    }
});
router.use(authenticate_1.authenticate);
// Organizers read event features so the event form only offers what the admin allows
router.get('/event-features', (0, authorizeRoles_1.authorizeRoles)(User_1.Role.ADMIN, User_1.Role.ORGANIZER), platformSettings_controller_1.platformSettingsController.getEventFeatures);
router.put('/event-features', (0, authorizeRoles_1.authorizeRoles)(User_1.Role.ADMIN), validate(platformSettings_validator_1.eventFeaturesSchema), platformSettings_controller_1.platformSettingsController.updateEventFeatures);
router.get('/notifications', (0, authorizeRoles_1.authorizeRoles)(User_1.Role.ADMIN), platformSettings_controller_1.platformSettingsController.getNotificationPreferences);
router.put('/notifications', (0, authorizeRoles_1.authorizeRoles)(User_1.Role.ADMIN), validate(platformSettings_validator_1.notificationPreferencesSchema), platformSettings_controller_1.platformSettingsController.updateNotificationPreferences);
router.get('/push-notifications', (0, authorizeRoles_1.authorizeRoles)(User_1.Role.ADMIN), platformSettings_controller_1.platformSettingsController.getPushPreferences);
router.put('/push-notifications', (0, authorizeRoles_1.authorizeRoles)(User_1.Role.ADMIN), validate(platformSettings_validator_1.notificationPreferencesSchema), platformSettings_controller_1.platformSettingsController.updatePushPreferences);
router.get('/pricing', (0, authorizeRoles_1.authorizeRoles)(User_1.Role.ADMIN), platformSettings_controller_1.platformSettingsController.getPricing);
router.put('/pricing', (0, authorizeRoles_1.authorizeRoles)(User_1.Role.ADMIN), validate(platformSettings_validator_1.pricingSchema), platformSettings_controller_1.platformSettingsController.updatePricing);
router.put('/gst', (0, authorizeRoles_1.authorizeRoles)(User_1.Role.ADMIN), validate(platformSettings_validator_1.gstSchema), platformSettings_controller_1.platformSettingsController.updateGst);
exports.default = router;
