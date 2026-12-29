"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.platformSettingsService = exports.DEFAULT_RATE_PER_INVITEE = void 0;
const currency_1 = require("../constants/currency");
const channelPricing_1 = require("./channelPricing");
const cache_1 = require("../infra/cache");
const mongoose_1 = __importDefault(require("mongoose"));
const User_1 = require("../models/User");
const PlatformSettings_1 = require("../models/PlatformSettings");
const PriceRateChange_1 = require("../models/PriceRateChange");
const Event_1 = require("../models/Event");
const Invitee_1 = require("../models/Invitee");
const Invitation_1 = require("../models/Invitation");
const Order_1 = require("../models/Order");
const KEY = 'global';
/** The platform's price for each channel: what the administrator saved, otherwise the decided defaults. DEFAULT_RATE_PER_INVITEE (used by
 *  the automated tests, 0 = free) replaces every default when set. */
function platformChannelRates(settings) {
    const saved = settings?.pricing?.channelRates;
    if (saved && channelPricing_1.RATE_KEYS.every((k) => Number.isFinite(saved[k])))
        return { email: saved.email, whatsapp: saved.whatsapp, all: saved.all, card: saved.card };
    const env = process.env.DEFAULT_RATE_PER_INVITEE;
    const n = env === undefined || env.trim() === '' ? NaN : Number(env);
    if (Number.isFinite(n) && n >= 0)
        return { email: n, whatsapp: n, all: n, card: n };
    return { ...channelPricing_1.DEFAULT_CHANNEL_RATES };
}
/** An organizer's own prices: set per channel, or (an earlier single special price) on WhatsApp, both and cards, with email at the platform's */
function organizerRates(user, platform) {
    const own = user?.customRates;
    if (own && channelPricing_1.RATE_KEYS.every((k) => Number.isFinite(own[k])))
        return { email: own.email, whatsapp: own.whatsapp, all: own.all, card: own.card };
    const single = user?.customRatePerInvitee;
    if (typeof single === 'number' && Number.isFinite(single) && single >= 0)
        return { email: platform.email, whatsapp: single, all: single, card: single };
    return null;
}
/** What an organizer is charged per invitee until an administrator sets a rate (Settings > Price Rate): invitations are never free by accident.
 *  DEFAULT_RATE_PER_INVITEE changes it (0 = free until a rate is set; the automated tests use that). */
exports.DEFAULT_RATE_PER_INVITEE = 3;
const defaultRate = () => {
    const v = process.env.DEFAULT_RATE_PER_INVITEE;
    const n = v === undefined || v.trim() === '' ? NaN : Number(v);
    return Number.isFinite(n) && n >= 0 ? n : exports.DEFAULT_RATE_PER_INVITEE;
};
const platformRate = (settings) => {
    const r = settings?.pricing?.ratePerInvitee;
    return typeof r === 'number' && Number.isFinite(r) && r > 0 ? r : defaultRate();
};
async function load() {
    // Upsert so the defaults exist without a separate seeding step
    return PlatformSettings_1.PlatformSettings.findOneAndUpdate({ key: KEY }, { $setOnInsert: { key: KEY } }, { returnDocument: 'after', upsert: true, setDefaultsOnInsert: true });
}
// The platform settings are read on almost every bill, notification and event, and change only when an administrator saves them (any write
// clears this cache: see models/PlatformSettings.ts). Readers use the cached copy (a plain object); anything that decides a write reads fresh.
async function loadCached() {
    return (0, cache_1.cached)('settings', 'global', 60, async () => JSON.parse(JSON.stringify(await load())));
}
const featureKeys = ['allowEventRSVP', 'acceptInvitedAttendees', 'chooseNotRespondedInvitees', 'chooseRSVPDeclinedInvitees', 'askFoodPreference'];
const notificationKeys = [
    'newOrganizerRegistration', 'newEventAdded', 'deactivatedOrganizerBySuperAdmin', 'changeInPrice',
    'invitationSendFailed', 'dayBeforeEventAlert', 'reportDownload', 'customTemplateRequest', 'newContactMessage',
    'guestCheckIns', 'invitationsSent', 'eventCancelled'
];
const pick = (src, keys) => Object.fromEntries(keys.map((k) => [k, !!src?.[k]]));
exports.platformSettingsService = {
    async getEventFeatures() {
        return pick((await loadCached()).eventFeatures, featureKeys);
    },
    async updateEventFeatures(features) {
        const set = Object.fromEntries(Object.entries(features).filter(([k]) => featureKeys.includes(k)).map(([k, v]) => [`eventFeatures.${k}`, !!v]));
        const doc = await PlatformSettings_1.PlatformSettings.findOneAndUpdate({ key: KEY }, { $set: set }, { returnDocument: 'after', upsert: true, setDefaultsOnInsert: true });
        return pick(doc.eventFeatures, featureKeys);
    },
    async getNotificationPreferences() {
        return pick((await loadCached()).notificationPreferences, notificationKeys);
    },
    async updateNotificationPreferences(prefs) {
        // the in-app choices that so far followed the email ones are written down first, so changing email leaves them as they were
        const before = await this.getPushPreferences();
        await PlatformSettings_1.PlatformSettings.updateOne({ key: KEY }, [{ $set: Object.fromEntries(notificationKeys.map((k) => [`pushPreferences.${k}`, { $ifNull: [`$pushPreferences.${k}`, before[k]] }])) }], { updatePipeline: true });
        const set = Object.fromEntries(Object.entries(prefs).filter(([k]) => notificationKeys.includes(k)).map(([k, v]) => [`notificationPreferences.${k}`, !!v]));
        const doc = await PlatformSettings_1.PlatformSettings.findOneAndUpdate({ key: KEY }, { $set: set }, { returnDocument: 'after', upsert: true, setDefaultsOnInsert: true });
        return pick(doc.notificationPreferences, notificationKeys);
    },
    async getPushPreferences() {
        const settings = await loadCached();
        return Object.fromEntries(notificationKeys.map((k) => [k, !!(settings.pushPreferences?.[k] ?? settings.notificationPreferences?.[k])]));
    },
    async updatePushPreferences(prefs) {
        const set = Object.fromEntries(Object.entries(prefs).filter(([k]) => notificationKeys.includes(k)).map(([k, v]) => [`pushPreferences.${k}`, !!v]));
        await PlatformSettings_1.PlatformSettings.findOneAndUpdate({ key: KEY }, { $set: set }, { returnDocument: 'after', upsert: true, setDefaultsOnInsert: true });
        return this.getPushPreferences();
    },
    async getPricing() {
        const settings = await loadCached();
        const history = await PriceRateChange_1.PriceRateChange.find().sort({ createdAt: -1 }).limit(100).populate('changedBy', 'fullName email').lean();
        return {
            ratePerInvitee: platformRate(settings),
            channelRates: platformChannelRates(settings),
            gstPercent: settings.pricing?.gstPercent ?? 18,
            currency: currency_1.PLATFORM_CURRENCY,
            updatedAt: settings.pricing?.updatedAt || null,
            history
        };
    },
    /**
     * Gives the rate to every event nothing has been sent for yet (no invitation delivered, no card made, nothing paid, not on Pay Later),
     * so the price shown for them is the price that will be charged. An event whose invitations went out keeps the rate it was sent at.
     * Organizers with a rate of their own are left to it. `organizerId` limits this to one organizer's events.
     */
    async applyRateToUnsentEvents(ratePerInvitee, organizerId) {
        const [sent, printed, paid, ownRate] = await Promise.all([
            Invitation_1.Invitation.distinct('eventId', { status: Invitation_1.InvitationDeliveryStatus.SENT }),
            Invitee_1.Invitee.distinct('eventId', { cardDownloadedAt: { $ne: null } }).setOptions({ includeArchived: true }),
            Order_1.Order.distinct('eventId', { kind: 'EVENT_BILL', status: Order_1.OrderStatus.PAID }),
            User_1.User.distinct('_id', { customRatePerInvitee: { $type: 'number' } })
        ]);
        const res = await Event_1.Event.updateMany({
            _id: { $nin: [...sent, ...printed, ...paid] },
            'payLater.setAt': { $exists: false },
            $and: [{ organizerId: { $nin: ownRate } }, ...(organizerId ? [{ organizerId: new mongoose_1.default.Types.ObjectId(organizerId) }] : [])],
            'pricing.ratePerInvitee': { $ne: ratePerInvitee }
        }, 
        // (field by field: which pricing rules the event is under stays with it)
        { $set: { 'pricing.ratePerInvitee': ratePerInvitee, 'pricing.currency': currency_1.PLATFORM_CURRENCY, 'pricing.lockedAt': new Date() } }, 
        // (not a change to the event itself: an open edit form must not be told the event was changed under it)
        { timestamps: false });
        return res.modifiedCount || 0;
    },
    // The new rate applies to new events and to existing ones with nothing sent yet; events already sent keep their rate
    async updateRate(actorId, ratePerInvitee) {
        const settings = await load();
        const rates = platformChannelRates(settings);
        // (an earlier admin screen saves one number: it is the WhatsApp price, and "both" stays above it)
        await PlatformSettings_1.PlatformSettings.updateOne({ key: KEY }, { $set: { 'pricing.channelRates': { ...rates, whatsapp: ratePerInvitee, all: rates.all > ratePerInvitee ? rates.all : ratePerInvitee + 1 } } });
        const previous = settings.pricing?.ratePerInvitee ?? null;
        if (previous !== null && Math.abs(previous - ratePerInvitee) < 0.00001) {
            // saved again unchanged: nothing to record, but events that missed the rate are brought to it
            await this.applyRateToUnsentEvents(ratePerInvitee);
            return this.getPricing();
        }
        const currency = currency_1.PLATFORM_CURRENCY;
        await PlatformSettings_1.PlatformSettings.updateOne({ key: KEY }, { $set: { 'pricing.ratePerInvitee': ratePerInvitee, 'pricing.updatedAt': new Date(), 'pricing.updatedBy': new mongoose_1.default.Types.ObjectId(actorId) } });
        await PriceRateChange_1.PriceRateChange.create({ previousRate: previous, newRate: ratePerInvitee, currency, changedBy: actorId });
        await this.applyRateToUnsentEvents(ratePerInvitee);
        return this.getPricing();
    },
    /** The administrator's price for each channel. Events with nothing sent or paid follow it; the others keep what they were sent at. */
    async updateChannelRates(actorId, rates) {
        const settings = await load();
        const previous = platformChannelRates(settings);
        await PlatformSettings_1.PlatformSettings.updateOne({ key: KEY }, { $set: { 'pricing.channelRates': rates, 'pricing.ratePerInvitee': rates.whatsapp, 'pricing.updatedAt': new Date(), 'pricing.updatedBy': new mongoose_1.default.Types.ObjectId(actorId) } });
        if (previous.whatsapp !== rates.whatsapp)
            await PriceRateChange_1.PriceRateChange.create({ previousRate: previous.whatsapp, newRate: rates.whatsapp, currency: currency_1.PLATFORM_CURRENCY, changedBy: actorId });
        return this.getPricing();
    },
    /** What applies to this organizer now: their own prices when an administrator set them, otherwise the platform's */
    async channelRatesFor(organizerId) {
        const defaults = platformChannelRates(await loadCached());
        const user = organizerId && mongoose_1.default.Types.ObjectId.isValid(String(organizerId))
            ? await User_1.User.findById(String(organizerId)).select('customRates customRatePerInvitee').lean() : null;
        const own = organizerRates(user, defaults);
        return { rates: own ?? defaults, custom: own !== null, defaults };
    },
    async setOrganizerChannelRates(organizerId, rates) {
        await User_1.User.updateOne({ _id: organizerId, role: 'ORGANIZER' }, rates
            ? { $set: { customRates: rates, customRatePerInvitee: rates.whatsapp } }
            : { $set: { customRatePerInvitee: null }, $unset: { customRates: 1 } });
        if (!rates)
            await this.applyRateToUnsentEvents(platformRate(await load()), organizerId);
        return this.rateForOrganizer(organizerId);
    },
    /** GST (%) added to every bill; the current value applies to bills made from now on */
    async gstPercent() {
        const settings = await loadCached();
        const g = Number(settings.pricing?.gstPercent);
        return Number.isFinite(g) && g >= 0 ? g : 18;
    },
    async updateGst(actorId, gstPercent) {
        await PlatformSettings_1.PlatformSettings.updateOne({ key: KEY }, { $set: { 'pricing.gstPercent': gstPercent, 'pricing.updatedAt': new Date(), 'pricing.updatedBy': new mongoose_1.default.Types.ObjectId(actorId) } });
        return this.getPricing();
    },
    // Rate snapshot stored on a newly created event
    async currentRateSnapshot(organizerId) {
        const settings = await loadCached();
        const custom = organizerId ? await this.customRateOf(organizerId) : null;
        return { ratePerInvitee: custom ?? platformRate(settings), currency: currency_1.PLATFORM_CURRENCY, lockedAt: new Date() };
    },
    /** The rate an administrator set for one organizer, or null when the platform rate applies to them */
    async customRateOf(organizerId) {
        if (!organizerId || !mongoose_1.default.Types.ObjectId.isValid(String(organizerId)))
            return null;
        const u = await User_1.User.findById(String(organizerId)).select('customRatePerInvitee').lean();
        const r = u?.customRatePerInvitee;
        return typeof r === 'number' && Number.isFinite(r) && r >= 0 ? r : null;
    },
    /** What an organizer is charged per invitee: their own rate when an administrator set one, otherwise the platform rate (null = none set) */
    async rateForOrganizer(organizerId) {
        const settings = await loadCached();
        const custom = await this.customRateOf(organizerId);
        const channel = await this.channelRatesFor(organizerId);
        return {
            customRate: custom, defaultRate: platformRate(settings), effectiveRate: custom ?? platformRate(settings), currency: currency_1.PLATFORM_CURRENCY,
            channelRates: channel.rates, defaultChannelRates: channel.defaults, customChannelRates: channel.custom
        };
    },
    async setOrganizerRate(actorId, organizerId, rate) {
        // (a single special price replaces per-channel ones)
        await User_1.User.updateOne({ _id: organizerId, role: 'ORGANIZER' }, { $set: { customRatePerInvitee: rate }, $unset: { customRates: 1 } });
        // back on the platform rate: their events with nothing sent take it
        if (rate === null)
            await this.applyRateToUnsentEvents(platformRate(await load()), organizerId);
        return this.rateForOrganizer(organizerId);
    },
    // For events created before rates were locked on events: the rate that was in effect at that time
    async rateInEffectAt(when) {
        const change = await PriceRateChange_1.PriceRateChange.findOne({ createdAt: { $lte: when } }).sort({ createdAt: -1 }).lean();
        return change ? change.newRate : null;
    },
    // Disabled options are forced off on events so the backend, not only the UI, honours the admin settings
    // On create the full rsvp block is written so schema defaults cannot re-enable a disabled option.
    async applyEventFeatureRules(eventData, isCreate = false) {
        const f = await this.getEventFeatures();
        if (isCreate && !eventData.rsvp)
            eventData.rsvp = {};
        if (eventData.rsvp) {
            if (!f.allowEventRSVP) {
                eventData.rsvp.enabled = false;
                delete eventData.rsvp.acceptanceLastDate;
            }
            if (!f.acceptInvitedAttendees)
                eventData.rsvp.allowAllInvited = false;
            if (!f.chooseNotRespondedInvitees)
                eventData.rsvp.allowNotResponded = false;
            if (!f.chooseRSVPDeclinedInvitees)
                eventData.rsvp.allowDeclined = false;
        }
        if (!f.askFoodPreference && eventData.dietaryPreference) {
            eventData.dietaryPreference.enabled = false;
        }
        return eventData;
    }
};
