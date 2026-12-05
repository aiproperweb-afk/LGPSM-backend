"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.gstSchema = exports.pricingSchema = exports.channelRatesSchema = exports.notificationPreferencesSchema = exports.eventFeaturesSchema = void 0;
const zod_1 = require("zod");
const channelPricing_1 = require("../services/channelPricing");
const flag = zod_1.z.boolean().optional();
exports.eventFeaturesSchema = zod_1.z.object({
    allowEventRSVP: flag,
    acceptInvitedAttendees: flag,
    chooseNotRespondedInvitees: flag,
    chooseRSVPDeclinedInvitees: flag,
    askFoodPreference: flag
}).strict();
exports.notificationPreferencesSchema = zod_1.z.object({
    newOrganizerRegistration: flag,
    newEventAdded: flag,
    deactivatedOrganizerBySuperAdmin: flag,
    changeInPrice: flag,
    invitationSendFailed: flag,
    dayBeforeEventAlert: flag,
    reportDownload: flag,
    customTemplateRequest: flag,
    // Added later than the other keys; optional so clients that don't send it yet keep working
    newContactMessage: flag.optional(),
    guestCheckIns: flag.optional(),
    invitationsSent: flag.optional(),
    eventCancelled: flag.optional()
}).strict();
const rate = zod_1.z.number().finite().min(0, 'Rate cannot be negative').max(20, 'The rate can be at most 20');
exports.channelRatesSchema = zod_1.z.object({ email: rate, whatsapp: rate, all: rate, card: rate }).strict().superRefine((r, ctx) => {
    const problem = (0, channelPricing_1.ratesProblem)(r);
    if (problem)
        ctx.addIssue({ code: 'custom', message: problem });
});
/** The prices per channel, or the one number an earlier admin screen sends */
exports.pricingSchema = zod_1.z.union([
    zod_1.z.object({ channelRates: exports.channelRatesSchema }).strict(),
    zod_1.z.object({ ratePerInvitee: rate }).strict()
]);
exports.gstSchema = zod_1.z.object({
    gstPercent: zod_1.z.number().finite().min(0, 'GST cannot be negative').max(50, 'GST looks too high')
}).strict();
