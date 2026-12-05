import { PLATFORM_CURRENCY } from '../constants/currency';
import { clearCacheOnWrite } from '../infra/cacheHooks';
import mongoose, { Document, Schema } from 'mongoose';

// Platform-wide settings managed by the Super Admin. Stored as a single document (key: 'global').

export interface IEventFeatures {
  allowEventRSVP: boolean;
  acceptInvitedAttendees: boolean;
  chooseNotRespondedInvitees: boolean;
  chooseRSVPDeclinedInvitees: boolean;
  askFoodPreference: boolean;
}

export interface INotificationPreferences {
  newOrganizerRegistration: boolean;
  newEventAdded: boolean;
  deactivatedOrganizerBySuperAdmin: boolean;
  changeInPrice: boolean;
  invitationSendFailed: boolean;
  dayBeforeEventAlert: boolean;
  reportDownload: boolean;
  customTemplateRequest: boolean;
  newContactMessage: boolean;
  guestCheckIns: boolean;
  invitationsSent: boolean;
  eventCancelled: boolean;
}

export interface IPlatformSettings extends Document {
  key: string;
  eventFeatures: IEventFeatures;
  /** which administrator alerts go out by email */
  notificationPreferences: INotificationPreferences;
  /** which alerts appear as in-app notifications (web and app); one never saved follows the email choice, as both did before */
  pushPreferences?: Partial<INotificationPreferences>;
  pricing: {
    // null until the admin sets a rate
    ratePerInvitee: number | null;
    /** price per guest for each way of inviting, before GST (services/channelPricing.ts) */
    channelRates?: { email: number; whatsapp: number; all: number; card: number };
    /** GST (%) added on top of the per-invitee charge in the bill; changed by the admin */
    gstPercent: number;
    currency: string;
    updatedAt?: Date;
    updatedBy?: mongoose.Types.ObjectId;
  };
  createdAt: Date;
  updatedAt: Date;
}

const on = { type: Boolean, default: true };
const off = { type: Boolean, default: false };

const PlatformSettingsSchema = new Schema<IPlatformSettings>(
  {
    key: { type: String, required: true, unique: true, default: 'global' },
    eventFeatures: {
      allowEventRSVP: on,
      acceptInvitedAttendees: on,
      chooseNotRespondedInvitees: on,
      chooseRSVPDeclinedInvitees: on,
      askFoodPreference: on
    },
    notificationPreferences: {
      newOrganizerRegistration: on,
      newEventAdded: on,
      deactivatedOrganizerBySuperAdmin: on,
      changeInPrice: on,
      invitationSendFailed: on,
      dayBeforeEventAlert: on,
      reportDownload: off,
      customTemplateRequest: on,
      newContactMessage: on,
      guestCheckIns: on,
      invitationsSent: on,
      eventCancelled: on
    },
    // (no defaults: see platformSettingsService.getPushPreferences)
    pushPreferences: {
      newOrganizerRegistration: Boolean,
      newEventAdded: Boolean,
      deactivatedOrganizerBySuperAdmin: Boolean,
      changeInPrice: Boolean,
      invitationSendFailed: Boolean,
      dayBeforeEventAlert: Boolean,
      reportDownload: Boolean,
      customTemplateRequest: Boolean,
      newContactMessage: Boolean,
      guestCheckIns: Boolean,
      invitationsSent: Boolean,
      eventCancelled: Boolean
    },
    pricing: {
      ratePerInvitee: { type: Number, default: null, min: 0 },
      channelRates: { type: new Schema({ email: Number, whatsapp: Number, all: Number, card: Number }, { _id: false }), default: undefined },
      gstPercent: { type: Number, default: 18, min: 0, max: 100 },
      currency: { type: String, default: PLATFORM_CURRENCY },
      updatedAt: { type: Date },
      updatedBy: { type: Schema.Types.ObjectId, ref: 'User' }
    }
  },
  { timestamps: true }
);

clearCacheOnWrite(PlatformSettingsSchema, 'settings');

export const PlatformSettings = mongoose.model<IPlatformSettings>('PlatformSettings', PlatformSettingsSchema);
