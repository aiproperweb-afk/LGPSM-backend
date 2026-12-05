import { z } from 'zod';
import { ratesProblem } from '../services/channelPricing';

const flag = z.boolean().optional();

export const eventFeaturesSchema = z.object({
  allowEventRSVP: flag,
  acceptInvitedAttendees: flag,
  chooseNotRespondedInvitees: flag,
  chooseRSVPDeclinedInvitees: flag,
  askFoodPreference: flag
}).strict();

export const notificationPreferencesSchema = z.object({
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

const rate = z.number().finite().min(0, 'Rate cannot be negative').max(20, 'The rate can be at most 20');
export const channelRatesSchema = z.object({ email: rate, whatsapp: rate, all: rate, card: rate }).strict().superRefine((r, ctx) => {
  const problem = ratesProblem(r);
  if (problem) ctx.addIssue({ code: 'custom', message: problem });
});

/** The prices per channel, or the one number an earlier admin screen sends */
export const pricingSchema = z.union([
  z.object({ channelRates: channelRatesSchema }).strict(),
  z.object({ ratePerInvitee: rate }).strict()
]);

export const gstSchema = z.object({
  gstPercent: z.number().finite().min(0, 'GST cannot be negative').max(50, 'GST looks too high')
}).strict();
