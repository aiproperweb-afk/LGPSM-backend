"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.reportService = void 0;
const systemUserAssignment_service_1 = require("./systemUserAssignment.service");
const billing_service_1 = require("./billing.service");
const currency_1 = require("../constants/currency");
const sessionAccess_1 = require("../utils/sessionAccess");
const guestCount_1 = require("../utils/guestCount");
const invitationContent_1 = require("../utils/invitationContent");
const mongoose_1 = __importDefault(require("mongoose"));
const platformSettings_service_1 = require("./platformSettings.service");
const PlatformSettings_1 = require("../models/PlatformSettings");
const Event_1 = require("../models/Event");
const Invitee_1 = require("../models/Invitee");
const CheckIn_1 = require("../models/CheckIn");
const Session_1 = require("../models/Session");
exports.reportService = {
    async getDashboardStats(user) {
        const isOrganizer = user.role !== 'ADMIN';
        const eventQuery = isOrganizer ? { organizerId: new mongoose_1.default.Types.ObjectId(user.userId) } : {};
        const totalEvents = await Event_1.Event.countDocuments(eventQuery);
        // Get all matching event IDs
        const events = await Event_1.Event.find(eventQuery, '_id');
        const eventIds = events.map(e => e._id);
        const totalInvitees = await Invitee_1.Invitee.countDocuments({ eventId: { $in: eventIds }, ...(0, sessionAccess_1.inSomeSessionFilter)() });
        const totalCheckIns = await CheckIn_1.CheckIn.countDocuments({ eventId: { $in: eventIds } });
        const rsvpStats = await Invitee_1.Invitee.aggregate([
            { $match: { eventId: { $in: eventIds } } },
            { $group: { _id: '$rsvpStatus', count: { $sum: 1 } } }
        ]);
        const rsvpSummary = {
            ACCEPTED: 0,
            DECLINED: 0,
            PENDING: 0
        };
        rsvpStats.forEach((stat) => {
            if (stat._id in rsvpSummary) {
                rsvpSummary[stat._id] = stat.count;
            }
        });
        return {
            totalEvents,
            totalInvitees,
            totalCheckIns,
            rsvpSummary
        };
    },
    async getEventReport(eventId, user) {
        const isOrganizer = user.role !== 'ADMIN';
        const eventQuery = { _id: eventId };
        if (isOrganizer) {
            eventQuery.organizerId = user.userId;
        }
        const event = await Event_1.Event.findOne(eventQuery);
        if (!event)
            throw new Error('EVENT_NOT_FOUND');
        const eventObjId = new mongoose_1.default.Types.ObjectId(eventId);
        const totalInvitees = await Invitee_1.Invitee.countDocuments({ eventId: eventObjId, ...(0, sessionAccess_1.inSomeSessionFilter)() });
        const totalCheckIns = await CheckIn_1.CheckIn.countDocuments({ eventId: eventObjId });
        // RSVP breakdown
        const rsvpStats = await Invitee_1.Invitee.aggregate([
            { $match: { eventId: eventObjId } },
            { $group: { _id: '$rsvpStatus', count: { $sum: 1 } } }
        ]);
        const rsvpSummary = { ACCEPTED: 0, DECLINED: 0, PENDING: 0 };
        rsvpStats.forEach((stat) => {
            if (stat._id in rsvpSummary) {
                rsvpSummary[stat._id] = stat.count;
            }
        });
        // Invitation Delivery Status breakdown
        const deliveryStats = await Invitee_1.Invitee.aggregate([
            { $match: { eventId: eventObjId } },
            { $group: { _id: '$invitationStatus', count: { $sum: 1 } } }
        ]);
        const deliverySummary = { SENT: 0, PENDING: 0, FAILED: 0 };
        deliveryStats.forEach((stat) => {
            if (stat._id in deliverySummary) {
                deliverySummary[stat._id] = stat.count;
            }
        });
        // Check-in Method breakdown (QR vs MANUAL)
        const methodStats = await CheckIn_1.CheckIn.aggregate([
            { $match: { eventId: eventObjId } },
            { $group: { _id: '$checkInMethod', count: { $sum: 1 } } }
        ]);
        const checkInMethods = { QR: 0, MANUAL: 0 };
        methodStats.forEach((stat) => {
            if (stat._id in checkInMethods) {
                checkInMethods[stat._id] = stat.count;
            }
        });
        // Distinct attendees (an invitee checked into several sessions counts once)
        const attendeeIds = await CheckIn_1.CheckIn.distinct('inviteeId', { eventId: eventObjId });
        const uniqueAttendees = attendeeIds.length;
        // System users assigned to this event
        const assignments = await (0, systemUserAssignment_service_1.activeAssignmentsOf)(eventObjId, 'userId sessionIds');
        const totalSystemUsers = assignments.length;
        // Sessions breakdown
        const sessions = await Session_1.Session.find({ eventId: eventObjId }).sort({ 'schedule.start': 1 });
        const todayStart = (0, invitationContent_1.startOfTodayInAppZone)();
        const sessionReports = await Promise.all(sessions.map(async (sess) => {
            const [count, sessionAttendees, invitedCount, checkInsToday, entered, expected] = await Promise.all([
                CheckIn_1.CheckIn.countDocuments({ eventId: eventObjId, sessionId: sess._id }),
                CheckIn_1.CheckIn.distinct('inviteeId', { eventId: eventObjId, sessionId: sess._id }),
                // Invitees with no explicit session rules may attend every session
                Invitee_1.Invitee.countDocuments({ eventId: eventObjId, ...(0, sessionAccess_1.inviteesAllowedFilter)(sess) }),
                CheckIn_1.CheckIn.countDocuments({ eventId: eventObjId, sessionId: sess._id, checkInAt: { $gte: todayStart } }),
                // people, not passes: one pass can let in several guests
                CheckIn_1.CheckIn.aggregate([{ $match: { eventId: eventObjId, sessionId: sess._id } }, { $group: { _id: null, n: { $sum: { $ifNull: ['$scanCount', 1] } } } }]),
                Invitee_1.Invitee.find({ eventId: eventObjId, ...(0, sessionAccess_1.inviteesAllowedFilter)(sess) }).select('guestCount').lean()
            ]);
            // Staff with no session restriction cover every session
            const systemUsers = assignments.filter((a) => !a.sessionIds || a.sessionIds.length === 0 || a.sessionIds.some((id) => id.toString() === sess._id.toString())).length;
            return {
                sessionId: sess._id,
                name: sess.name,
                checkInCount: count,
                attendeeCount: sessionAttendees.length,
                invitedCount,
                checkInsToday,
                admittedCount: entered[0]?.n || 0,
                expectedGuests: expected.reduce((n, g) => n + (0, guestCount_1.guestLimit)(g), 0),
                systemUsers,
                accessControl: sess.accessControl,
                schedule: sess.schedule
            };
        }));
        const attendanceRate = totalInvitees > 0 ? ((uniqueAttendees / totalInvitees) * 100).toFixed(2) + '%' : '0.00%';
        return {
            event: {
                id: event._id,
                title: event.title,
                schedule: event.schedule,
                format: event.format
            },
            attendanceRate,
            totalInvitees,
            totalCheckIns,
            uniqueAttendees,
            totalSessions: sessions.length,
            totalSystemUsers,
            rsvpSummary,
            deliverySummary,
            // The server's own view of whether editing is closed (an invitation was sent or tried, or cards were made). The guests' statuses above can disagree
            // with it (for example after a list was replaced), so the screens lock Edit by this, as the server does when saving.
            invitationsStarted: await (await Promise.resolve().then(() => __importStar(require('./event.service')))).eventService.invitationsStarted(eventObjId),
            checkInMethods,
            sessionReports
        };
    },
    // Platform earnings per event: guests billed for (WhatsApp invitation or printed card) x the event's locked per-invitee rate.
    // Events created before rates were locked use the rate that was in effect when they were created.
    async getEarnings(filter = {}) {
        const query = { status: { $ne: 'CANCELLED' } };
        if (filter.from || filter.to) {
            query['schedule.start'] = {};
            if (filter.from)
                query['schedule.start'].$gte = filter.from;
            if (filter.to)
                query['schedule.start'].$lte = filter.to;
        }
        if (filter.eventId) {
            query._id = filter.eventId;
        }
        if (filter.organizerId) {
            query.organizerId = filter.organizerId;
        }
        const events = await Event_1.Event.find(query)
            .select('title schedule createdAt organizerId pricing status invitationType payLater paymentRequest')
            .populate('organizerId', 'fullName email phone profile customRatePerInvitee')
            .sort({ 'schedule.start': -1 })
            .lean();
        // events under the earlier rules: guests invited on WhatsApp or given a printed card
        const billed = await (0, billing_service_1.billedGuestsByEvent)(events.map((e) => e._id));
        const settings = await PlatformSettings_1.PlatformSettings.findOne({ key: 'global' }).lean();
        const currency = currency_1.PLATFORM_CURRENCY; // one platform currency; the stored setting is not consulted for it
        const { channelEarnings, pricingModelOf } = await Promise.resolve().then(() => __importStar(require('./billing.service')));
        // when each event was last paid for online (the date the Earnings table shows)
        const { Order, OrderStatus } = await Promise.resolve().then(() => __importStar(require('../models/Order')));
        const paidRows = events.length
            ? await Order.aggregate([
                { $match: { eventId: { $in: events.map((e) => e._id) }, kind: 'EVENT_BILL', status: OrderStatus.PAID } },
                { $group: { _id: '$eventId', at: { $max: '$updatedAt' } } }
            ])
            : [];
        const lastPaid = new Map(paidRows.map((r) => [String(r._id), r.at]));
        const rowsRaw = await Promise.all(events.map(async (e) => {
            const org0 = e.organizerId || {};
            if ((await pricingModelOf({ ...e, organizerId: org0._id })) === 'CHANNEL') {
                const used = await channelEarnings({ ...e, organizerId: org0._id });
                return {
                    eventId: String(e._id), eventName: e.title, organizerId: org0._id ? String(org0._id) : null,
                    organizerName: org0.profile?.organizationName || org0.fullName || '', organizerEmail: org0.email || '', organizerPhone: org0.phone || '',
                    eventStart: e.schedule?.start, createdAt: e.createdAt, invitesSent: used.invites, ratePerInvitee: used.rate, rates: used.rates,
                    rateSource: typeof org0.customRatePerInvitee === 'number' ? 'organizer' : used.rate === null ? 'unset' : 'locked',
                    amount: used.amount
                };
            }
            const locked = e.pricing && e.pricing.lockedAt;
            // as billed: the organizer's own rate when an administrator set one, otherwise the event's
            const own = e.organizerId?.customRatePerInvitee;
            const rate = typeof own === 'number' ? own : locked ? e.pricing.ratePerInvitee ?? null : await platformSettings_service_1.platformSettingsService.rateInEffectAt(new Date(e.createdAt));
            const invites = billed.get(String(e._id))?.size || 0;
            const org = e.organizerId || {};
            return {
                eventId: String(e._id),
                eventName: e.title,
                organizerId: org._id ? String(org._id) : null,
                organizerName: org.profile?.organizationName || org.fullName || '',
                organizerEmail: org.email || '',
                organizerPhone: org.phone || '',
                eventStart: e.schedule?.start,
                createdAt: e.createdAt,
                invitesSent: invites,
                ratePerInvitee: rate,
                rateSource: typeof own === 'number' ? 'organizer' : locked ? 'locked' : rate === null ? 'unset' : 'historical',
                amount: rate === null ? null : Math.round(invites * rate * 100) / 100
            };
        }));
        const rows = rowsRaw.map((r) => ({ ...r, lastPaidAt: lastPaid.get(r.eventId) || null }));
        return {
            currency,
            currentRate: settings?.pricing?.ratePerInvitee ?? null,
            totalAmount: Math.round(rows.reduce((sum, r) => sum + (r.amount || 0), 0) * 100) / 100,
            totalInvitesSent: rows.reduce((sum, r) => sum + r.invitesSent, 0),
            eventsWithoutRate: rows.filter((r) => r.ratePerInvitee === null).length,
            events: rows
        };
    },
    // Platform home screen for ADMIN: total revenue/events, a monthly revenue series for the
    // selected range, and the organizers generating the most revenue in that range.
    async getAdminOverview(filter = {}) {
        const earnings = await this.getEarnings(filter);
        const monthBuckets = new Map();
        const organizerTotals = new Map();
        for (const row of earnings.events) {
            if (!row.eventStart || row.amount === null)
                continue;
            const date = new Date(row.eventStart);
            const key = `${date.getFullYear()}-${date.getMonth()}`;
            const label = date.toLocaleDateString('en-US', { month: 'short', year: 'numeric' }).toUpperCase();
            const bucket = monthBuckets.get(key) || { label, year: date.getFullYear(), month: date.getMonth(), amount: 0 };
            bucket.amount += row.amount;
            monthBuckets.set(key, bucket);
            if (row.organizerId) {
                const org = organizerTotals.get(row.organizerId) || {
                    organizerId: row.organizerId,
                    name: row.organizerName,
                    email: row.organizerEmail,
                    phone: row.organizerPhone,
                    amount: 0
                };
                org.amount += row.amount;
                organizerTotals.set(row.organizerId, org);
            }
        }
        const revenueByMonth = Array.from(monthBuckets.values())
            .sort((a, b) => a.year - b.year || a.month - b.month)
            .map(({ label, amount }) => ({ label, amount: Math.round(amount * 100) / 100 }));
        const topOrganizers = Array.from(organizerTotals.values())
            .sort((a, b) => b.amount - a.amount)
            .slice(0, 5)
            .map((o) => ({ ...o, amount: Math.round(o.amount * 100) / 100 }));
        return {
            currency: earnings.currency,
            totalRevenue: earnings.totalAmount,
            totalEvents: earnings.events.length,
            revenueByMonth,
            topOrganizers
        };
    }
};
