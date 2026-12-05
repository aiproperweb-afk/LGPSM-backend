"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.platformSettingsController = void 0;
const platformSettings_service_1 = require("../services/platformSettings.service");
const alert_service_1 = require("../services/alert.service");
const channelPricing_1 = require("../services/channelPricing");
exports.platformSettingsController = {
    async getEventFeatures(_req, res, next) {
        try {
            res.status(200).json({ success: true, data: await platformSettings_service_1.platformSettingsService.getEventFeatures() });
        }
        catch (error) {
            next(error);
        }
    },
    async updateEventFeatures(req, res, next) {
        try {
            res.status(200).json({ success: true, data: await platformSettings_service_1.platformSettingsService.updateEventFeatures(req.body) });
        }
        catch (error) {
            next(error);
        }
    },
    async getNotificationPreferences(_req, res, next) {
        try {
            res.status(200).json({ success: true, data: await platformSettings_service_1.platformSettingsService.getNotificationPreferences() });
        }
        catch (error) {
            next(error);
        }
    },
    async updateNotificationPreferences(req, res, next) {
        try {
            res.status(200).json({ success: true, data: await platformSettings_service_1.platformSettingsService.updateNotificationPreferences(req.body) });
        }
        catch (error) {
            next(error);
        }
    },
    async getPushPreferences(_req, res, next) {
        try {
            res.status(200).json({ success: true, data: await platformSettings_service_1.platformSettingsService.getPushPreferences() });
        }
        catch (error) {
            next(error);
        }
    },
    async updatePushPreferences(req, res, next) {
        try {
            res.status(200).json({ success: true, data: await platformSettings_service_1.platformSettingsService.updatePushPreferences(req.body) });
        }
        catch (error) {
            next(error);
        }
    },
    async getPricing(_req, res, next) {
        try {
            res.status(200).json({ success: true, data: await platformSettings_service_1.platformSettingsService.getPricing() });
        }
        catch (error) {
            next(error);
        }
    },
    async updateGst(req, res, next) {
        try {
            const before = await platformSettings_service_1.platformSettingsService.gstPercent();
            const data = await platformSettings_service_1.platformSettingsService.updateGst(req.user.userId, req.body.gstPercent);
            if (before !== data.gstPercent) {
                await alert_service_1.alertService.notifyAdmins('changeInPrice', {
                    type: 'BILLING',
                    title: 'GST changed',
                    message: `GST on invitation bills changed from ${before}% to ${data.gstPercent}%. It applies to bills made from now on.`
                });
            }
            res.status(200).json({ success: true, data });
        }
        catch (error) {
            next(error);
        }
    },
    async updatePricing(req, res, next) {
        try {
            const actorId = req.user.userId;
            const before = (await platformSettings_service_1.platformSettingsService.getPricing()).channelRates;
            const data = req.body.channelRates
                ? await platformSettings_service_1.platformSettingsService.updateChannelRates(actorId, req.body.channelRates)
                : await platformSettings_service_1.platformSettingsService.updateRate(actorId, req.body.ratePerInvitee);
            const now = data.channelRates;
            if (channelPricing_1.RATE_KEYS.some((k) => before[k] !== now[k])) {
                await alert_service_1.alertService.notifyAdmins('changeInPrice', {
                    type: 'BILLING',
                    title: 'Prices per guest changed',
                    message: `Per guest, before GST (${data.currency}): Email ${now.email}, WhatsApp ${now.whatsapp}, Email + WhatsApp ${now.all}, printed card ${now.card}. They apply to new events and to events with nothing sent yet.`
                });
            }
            res.status(200).json({ success: true, data });
        }
        catch (error) {
            next(error);
        }
    }
};
