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
exports.eventService = exports.EventService = void 0;
exports.normalizeLocation = normalizeLocation;
exports.purgeOperationalData = purgeOperationalData;
const sessionAccess_1 = require("../utils/sessionAccess");
const Invoice_1 = require("../models/Invoice");
const mediaStorage_1 = require("./mediaStorage");
const systemUserAssignment_service_1 = require("./systemUserAssignment.service");
const category_service_1 = require("./category.service");
const event_repository_1 = require("../repositories/event.repository");
const Event_1 = require("../models/Event");
const Category_1 = require("../models/Category");
const template_service_1 = require("./template.service");
const Session_1 = require("../models/Session");
const Invitee_1 = require("../models/Invitee");
const Invitation_1 = require("../models/Invitation");
const InvitationJob_1 = require("../models/InvitationJob");
const CheckIn_1 = require("../models/CheckIn");
const SystemUserAssignment_1 = require("../models/SystemUserAssignment");
const User_1 = require("../models/User");
const mongoose_1 = __importDefault(require("mongoose"));
const Template_1 = require("../models/Template");
const eventLimits_1 = require("../constants/eventLimits");
const masterCard_1 = require("../constants/masterCard");
const defaultTemplates_1 = require("./cardTemplates/defaultTemplates");
const themes_1 = require("./cardTemplates/themes");
/** Is this template an uploaded design owned by this organizer (the one kind that is kept while the master card is the only shared design)? */
async function isOwnUploadOf(templateId, organizerId) {
    if (!templateId || !mongoose_1.default.Types.ObjectId.isValid(String(templateId)) || !mongoose_1.default.Types.ObjectId.isValid(organizerId))
        return false;
    return !!(await Template_1.Template.exists({ _id: String(templateId), ownerId: organizerId, cardDesign: 'CUSTOM', isActive: { $ne: false } }));
}
/** May the event keep this template in master-card-only mode? A current shared design, or the organizer's own upload. */
async function isOfferedTemplate(templateId, organizerId) {
    if (!templateId || !mongoose_1.default.Types.ObjectId.isValid(String(templateId)))
        return false;
    if (await Template_1.Template.exists({ _id: String(templateId), cardDesign: { $in: themes_1.SHARED_DESIGNS }, isActive: { $ne: false } }))
        return true;
    // a design an administrator uploaded and published for everyone
    if (await Template_1.Template.exists({ _id: String(templateId), ...masterCard_1.SHARED_UPLOAD_FILTER, isActive: { $ne: false } }))
        return true;
    return isOwnUploadOf(templateId, organizerId);
}
const eventAccess_1 = require("../utils/eventAccess");
const platformSettings_service_1 = require("./platformSettings.service");
const alert_service_1 = require("./alert.service");
const cancellationNotice_service_1 = require("./cancellationNotice.service");
const admissionWindow_1 = require("../utils/admissionWindow");
const eventLifecycle_1 = require("../utils/eventLifecycle");
const guestContact_1 = require("../utils/guestContact");
const invitationContent_1 = require("../utils/invitationContent");
const User_2 = require("../models/User");
const CredentialEvent_1 = require("../models/CredentialEvent");
const CardNumber_1 = require("../models/CardNumber");
const PassNotice_1 = require("../models/PassNotice");
const CancellationNotice_1 = require("../models/CancellationNotice");
const InviteeSet_1 = require("../models/InviteeSet");
const Notification_1 = require("../models/Notification");
const Media_1 = require("../models/Media");
// Client-writable event fields. Anything else in a request body (organizerId, status flags,
// operationalDataCleared, pricing, ...) is server-controlled and is dropped before it reaches the database.
const EVENT_WRITABLE_FIELDS = [
    'title', 'description', 'categoryId', 'subcategoryId', 'format', 'location', 'contactNumber', 'hostName',
    'schedule', 'admission', 'rsvp', 'attendeeSettings', 'dietaryPreference', 'templateId', 'invitationType', 'cardInfo', 'cardDisplay', 'media'
];
/**
 * Clients send a pin as [longitude, latitude]; the database keeps a GeoJSON Point (which the 2dsphere index needs).
 * Anything that is not a real coordinate pair is dropped, so a bad value can never reach the index.
 */
function normalizeLocation(location) {
    if (!location || typeof location !== 'object' || Array.isArray(location))
        return location;
    const { coordinates, ...rest } = location;
    const pair = Array.isArray(coordinates) ? coordinates : coordinates?.type === 'Point' ? coordinates.coordinates : null;
    const valid = Array.isArray(pair) && pair.length === 2 && pair.every((n) => typeof n === 'number' && Number.isFinite(n))
        && Math.abs(pair[0]) <= 180 && Math.abs(pair[1]) <= 90;
    return valid ? { ...rest, coordinates: { type: 'Point', coordinates: [pair[0], pair[1]] } } : rest;
}
const pickEventFields = (data, extra = []) => {
    const out = {};
    for (const key of [...EVENT_WRITABLE_FIELDS, ...extra]) {
        if (data && data[key] !== undefined)
            out[key] = data[key];
    }
    if (out.location !== undefined)
        out.location = normalizeLocation(out.location);
    return out;
};
/**
 * An admin's uploaded design can hold fewer title characters than the usual limit (templateData.titleMaxChars, worked out from its title area).
 * The Add Event form applies the same number; the server checks it too, so the two always agree.
 */
async function assertTitleFitsTemplate(templateId, title) {
    if (!templateId || typeof title !== 'string' || !mongoose_1.default.Types.ObjectId.isValid(String(templateId)))
        return;
    const t = await Template_1.Template.findById(String(templateId)).select('templateData').lean();
    const max = Number(t?.templateData?.titleMaxChars);
    if (Number.isFinite(max) && max > 0 && title.trim().length > Math.min(eventLimits_1.EVENT_TITLE_MAX_LENGTH, max)) {
        throw { statusCode: 400, message: `Title cannot exceed ${Math.min(eventLimits_1.EVENT_TITLE_MAX_LENGTH, max)} characters on this template.` };
    }
}
/**
 * An uploaded card (a static design) is the card exactly as it was uploaded, so it can only be sent: print-ready cards are drawn from a live
 * template. An event set to Print only or Print and Digital both therefore cannot use one.
 */
async function assertTemplateFitsInvitationType(templateId, invitationType) {
    // with "Print and Digital both" the guest's QR is placed on the uploaded picture (see withPrintQr); Print only keeps to ready templates
    if (invitationType !== 'PRINT')
        return;
    if (!templateId || !mongoose_1.default.Types.ObjectId.isValid(String(templateId)))
        return;
    const t = await Template_1.Template.findById(String(templateId)).select('templateData').lean();
    if (t?.templateData?.uploaded === true && t?.templateData?.dynamicDetails !== true) {
        throw { statusCode: 400, code: 'STATIC_CARD_NOT_ALLOWED', message: 'An uploaded card cannot be used for Print only. Choose Digital only or Print and Digital both, or choose a ready template.' };
    }
}
class EventService {
    /** True once any invitation for the event was sent or attempted, or its print-ready cards were made (the event is locked from then on). */
    async invitationsStarted(eventId) {
        if (await Event_1.Event.exists({ _id: eventId, cardsDownloadedAt: { $ne: null } }))
            return true;
        return !!(await Invitation_1.Invitation.exists({ eventId, status: { $in: [Invitation_1.InvitationDeliveryStatus.SENT, Invitation_1.InvitationDeliveryStatus.FAILED] } }));
    }
    /**
     * Creates a new event for an organizer.
     *
     * Rate Locking & Pricing Business Rule:
     * - When an event is created, `platformSettingsService.currentRateSnapshot()` captures the global
     *   per-invitee price rate in effect at that moment.
     * - This rate (`pricing.ratePerInvitee`) stays with the event once anything has been sent for it.
     * - Until then, a change of the platform's rate (by Super Admin) applies to it as well
     *   (platformSettingsService.applyRateToUnsentEvents).
     */
    async createEvent(organizerId, rawEventData, adminActorId) {
        // The owner is always the authenticated caller (or, for admins, the id the controller passes in)
        const eventData = pickEventFields(rawEventData, ['startDate', 'endDate']);
        // Resolve Category
        let categoryId = eventData.categoryId;
        let categoryExists = categoryId && mongoose_1.default.Types.ObjectId.isValid(categoryId)
            ? await Category_1.Category.findById(categoryId)
            : null;
        // another organizer's custom category is treated as missing
        if (categoryExists && !(await (0, category_service_1.canUseCategory)(String(categoryId), eventData.subcategoryId ? String(eventData.subcategoryId) : undefined, String(organizerId))))
            categoryExists = null;
        if (categoryId && !categoryExists) {
            const err = new Error('CATEGORY_NOT_FOUND');
            err.statusCode = 400;
            throw err;
        }
        if (!categoryExists) {
            // the platform's own General, never an organizer's private category that happens to share the name
            let defaultCat = await Category_1.Category.findOne({ name: 'General', ownerId: null });
            if (!defaultCat) {
                defaultCat = await Category_1.Category.create({ name: 'General', isActive: true });
            }
            categoryId = defaultCat?._id;
        }
        // Validate Template if provided
        if (eventData.templateId && mongoose_1.default.Types.ObjectId.isValid(eventData.templateId)) {
            // a template another organizer owns is treated like a missing one
            if (!(await template_service_1.templateService.isUsableByOrganizer(String(eventData.templateId), String(organizerId)))) {
                // An admin creating this event for an organizer may have picked a design they uploaded themselves: the organizer gets their own copy
                const copyId = adminActorId ? await template_service_1.templateService.copyOwnTemplateFor(String(eventData.templateId), adminActorId, String(organizerId)) : null;
                if (copyId)
                    eventData.templateId = copyId;
                else
                    delete eventData.templateId;
            }
        }
        else {
            delete eventData.templateId;
        }
        // in master-card-only mode an event with no current design chosen (none, or an older one) is made with the master card
        if ((0, masterCard_1.masterCardOnly)() && !(await isOfferedTemplate(eventData.templateId, String(organizerId)))) {
            const masterId = await (0, defaultTemplates_1.ensureMasterTemplate)();
            if (masterId)
                eventData.templateId = masterId;
        }
        await assertTitleFitsTemplate(eventData.templateId, eventData.title);
        await assertTemplateFitsInvitationType(eventData.templateId, eventData.invitationType);
        const now = new Date();
        const tomorrow = new Date(now.getTime() + 86400000);
        const startVal = eventData.schedule?.start || eventData.startDate || now;
        const endVal = eventData.schedule?.end || eventData.endDate || tomorrow;
        const startAt = new Date(startVal), endAt = new Date(endVal);
        if (Number.isNaN(startAt.getTime()) || Number.isNaN(endAt.getTime()))
            throw { statusCode: 400, message: 'Enter a valid start and end date.' };
        if (endAt.getTime() <= startAt.getTime())
            throw { statusCode: 400, message: 'The event must end after it starts.' };
        // Admin event settings apply on the server too
        await platformSettings_service_1.platformSettingsService.applyEventFeatureRules(eventData, true);
        const targetOrganizer = organizerId;
        const admissionError = (0, admissionWindow_1.validateAdmissionInput)({ start: new Date(startVal), end: new Date(endVal) }, eventData.admission);
        if (admissionError)
            throw { statusCode: 400, message: admissionError };
        // Force organizerId and default status to PUBLISHED so it shows on event listing
        const dataToCreate = {
            ...eventData,
            categoryId,
            description: eventData.description || eventData.title || 'Event Description',
            format: eventData.format || 'PHYSICAL',
            schedule: {
                start: new Date(startVal),
                end: new Date(endVal)
            },
            organizerId: new mongoose_1.default.Types.ObjectId(targetOrganizer),
            status: 'PUBLISHED',
            // The per-invitee rate in force now goes on the event; a later change reaches it only while nothing has been sent
            pricing: await platformSettings_service_1.platformSettingsService.currentRateSnapshot(targetOrganizer)
        };
        const created = await event_repository_1.eventRepository.create(dataToCreate);
        await alert_service_1.alertService.notifyAdmins('newEventAdded', {
            type: 'EVENT',
            title: 'New event added',
            message: created.schedule?.start
                ? `"${created.title}" was created and starts ${(0, invitationContent_1.formatCardDate)(new Date(created.schedule.start))}, ${(0, invitationContent_1.formatCardTime)(new Date(created.schedule.start))}.`
                : `"${created.title}" was created.`,
            entityType: 'Event',
            entityId: created._id
        });
        // the organizer's own actions are on their notification list too
        if (!adminActorId || String(adminActorId) === String(targetOrganizer)) {
            await alert_service_1.alertService.notifyUser(targetOrganizer, { type: 'EVENT', title: 'Event created', message: `"${created.title}" was created successfully.`, entityType: 'Event', entityId: created._id });
        }
        // an administrator created it on the organizer's behalf: the organizer is told
        if (adminActorId && String(adminActorId) !== String(targetOrganizer)) {
            await alert_service_1.alertService.notifyUser(targetOrganizer, {
                type: 'EVENT',
                title: 'An administrator created an event for you',
                message: `"${created.title}" was created for you by an administrator. Open it to see the details, add invitees and send the invitations.`,
                entityType: 'Event',
                entityId: created._id
            });
        }
        return created;
    }
    /** The accounts an admin may create an event for: real, active organizers. Checked before anything is created. */
    async resolveOrganizerTargets(ids) {
        const unique = [...new Set(ids.map(String))];
        const refuse = { statusCode: 400, message: 'Choose active organizers for this event.' };
        if (unique.length === 0 || unique.length > 200 || unique.some((id) => !/^[0-9a-fA-F]{24}$/.test(id)))
            throw refuse;
        const found = await User_2.User.countDocuments({ _id: { $in: unique }, role: User_1.Role.ORGANIZER, isActive: true });
        if (found !== unique.length)
            throw refuse;
        return unique;
    }
    async getEventsByOrganizer(organizerId, filter, pagination, role) {
        // Admins can review every organizer's events (read-only); organizers only see their own
        if (role === User_1.Role.ADMIN) {
            return await event_repository_1.eventRepository.findAll(filter, pagination);
        }
        return await event_repository_1.eventRepository.findByOrganizer(organizerId, filter, pagination);
    }
    async getEventById(eventId, organizerId, role) {
        const event = role === User_1.Role.ADMIN
            ? await Event_1.Event.findById(eventId).populate('organizerId', 'fullName email')
            : await (0, eventAccess_1.findManageableEvent)(eventId, organizerId, role);
        if (!event) {
            throw new Error('EVENT_NOT_FOUND');
        }
        return event;
    }
    // The three numbers on an event's tab strip (sessions, invitees, assigned staff) in one request, instead of three list calls.
    // Each count matches what the corresponding list reports: the Invitee model already leaves set-aside guests out of counts.
    async getEventCounts(eventId, organizerId, role) {
        const event = await (0, eventAccess_1.findManageableEvent)(eventId, organizerId, role);
        if (!event)
            throw new Error('EVENT_NOT_FOUND');
        const [sessions, invitees, assignments] = await Promise.all([
            Session_1.Session.countDocuments({ eventId }),
            Invitee_1.Invitee.countDocuments({ eventId, ...(0, sessionAccess_1.inSomeSessionFilter)() }),
            (0, systemUserAssignment_service_1.activeAssignmentsOf)(eventId).then((rows) => rows.length),
        ]);
        return { sessions, invitees, assignments };
    }
    // Read model for detail screens: resolves the related category, subcategory and template for display
    async getEventDetails(eventId, organizerId, role) {
        const event = await this.getEventById(eventId, organizerId, role);
        await event.populate([
            { path: 'categoryId', select: 'name subcategories ownerId' },
            { path: 'templateId', select: 'name previewImageKey isActive templateData cardDesign' },
            { path: 'organizerId', select: 'fullName email profile.organizationName profile.logoKey profile.invitationChannel' },
        ]);
        const json = event.toJSON();
        // subcategoryId references an embedded subcategory of the category; expose its name alongside the id
        const category = json.categoryId;
        if (json.subcategoryId && category && Array.isArray(category.subcategories)) {
            const sub = category.subcategories.find((s) => String(s._id) === String(json.subcategoryId));
            if (sub)
                json.subcategory = { _id: sub._id, name: sub.name, isCustom: !!sub.ownerId };
        }
        if (category && typeof category === 'object')
            delete category.subcategories;
        // the same "Number of invites" the events list gives (the detail page's status pill reads it; it was missing here, so a sent event showed "Invitation not sent")
        json.invitationsSent = (await (0, event_repository_1.getInvitationCounts)([event._id])).get(String(event._id)) || 0;
        json.cardsDownloaded = !!event.cardsDownloadedAt;
        return json;
    }
    async updateEvent(eventId, organizerId, rawUpdateData, role, expectedUpdatedAt) {
        const updateData = pickEventFields(rawUpdateData);
        const existingEvent = await (0, eventAccess_1.findManageableEvent)(eventId, organizerId, role);
        if (!existingEvent)
            throw new Error('EVENT_NOT_FOUND');
        // A closed or cancelled event is a historical record
        if (existingEvent.status === Event_1.EventStatus.COMPLETED || existingEvent.status === Event_1.EventStatus.CANCELLED)
            throw new Error('EVENT_CLOSED');
        // ... and so is one whose end time has passed
        if ((0, eventLifecycle_1.eventHasEnded)(existingEvent))
            throw new Error('EVENT_ENDED');
        // Feedback 14: once invitations have gone out (or were attempted), neither the organizer nor an admin can edit
        // the event, so guests' cards and passes always match what was sent. The web edit form applies the same rule.
        if (await this.invitationsStarted(existingEvent._id))
            throw new Error('EVENT_LOCKED');
        // The editor opened a version of the event; if someone has saved it since, this edit would silently overwrite their change
        const staleCheck = () => { throw Object.assign(new Error('EVENT_EDIT_CONFLICT'), { currentVersion: existingEvent.updatedAt }); };
        if (expectedUpdatedAt && new Date(existingEvent.updatedAt).getTime() !== expectedUpdatedAt.getTime())
            staleCheck();
        // Validate references if they are being updated
        const categoryChanged = !!updateData.categoryId && updateData.categoryId !== existingEvent.categoryId?.toString();
        const subcategoryChanged = !!updateData.subcategoryId && updateData.subcategoryId !== existingEvent.subcategoryId?.toString();
        if (categoryChanged || subcategoryChanged) {
            // judged for the event's owner, whoever is editing: another organizer's custom category or subcategory counts as missing
            const nextCategoryId = String(updateData.categoryId || existingEvent.categoryId);
            const categoryExists = await Category_1.Category.findById(nextCategoryId);
            if (!categoryExists || !(await (0, category_service_1.canUseCategory)(nextCategoryId, updateData.subcategoryId ? String(updateData.subcategoryId) : undefined, String(existingEvent.organizerId))))
                throw new Error('CATEGORY_NOT_FOUND');
        }
        if (updateData.templateId && updateData.templateId !== existingEvent.templateId?.toString()) {
            if (!(await template_service_1.templateService.isUsableByOrganizer(String(updateData.templateId), String(existingEvent.organizerId)))) {
                // An admin editing an organizer's event may pick a design they uploaded themselves: the organizer gets their own copy
                const copyId = role === User_1.Role.ADMIN ? await template_service_1.templateService.copyOwnTemplateFor(String(updateData.templateId), organizerId, String(existingEvent.organizerId)) : null;
                if (!copyId)
                    throw new Error('TEMPLATE_NOT_FOUND');
                updateData.templateId = copyId;
            }
        }
        // while the master card is the only shared design, an event is only ever made with it, or with the organizer's own uploaded design
        if (updateData.templateId && (0, masterCard_1.masterCardOnly)() && !(await isOfferedTemplate(updateData.templateId, String(existingEvent.organizerId)))) {
            const masterId = await (0, defaultTemplates_1.ensureMasterTemplate)();
            if (masterId)
                updateData.templateId = masterId;
        }
        // a new title or a new template: the title must fit the template's design (older events are left as they are until one of them changes)
        if (updateData.title !== undefined || updateData.templateId) {
            await assertTitleFitsTemplate(updateData.templateId ?? existingEvent.templateId?._id ?? existingEvent.templateId, updateData.title ?? existingEvent.title);
        }
        // a new type or a new template: an uploaded card cannot go with Print only
        if (updateData.invitationType !== undefined || updateData.templateId) {
            await assertTemplateFitsInvitationType(updateData.templateId ?? existingEvent.templateId?._id ?? existingEvent.templateId, updateData.invitationType ?? existingEvent.invitationType);
        }
        // Print only takes guests with no email or mobile; an event that sends invitations cannot reach them
        if (updateData.invitationType && (0, guestContact_1.contactOptional)(existingEvent) && !(0, guestContact_1.contactOptional)(updateData)) {
            const unreachable = await Invitee_1.Invitee.countDocuments({ eventId: existingEvent._id, ...guestContact_1.NO_CONTACT_FILTER });
            if (unreachable > 0) {
                throw { statusCode: 409, code: 'GUESTS_WITHOUT_CONTACT', message: `${unreachable} guest${unreachable === 1 ? ' has' : 's have'} no email or mobile number, so an invitation cannot be sent to them. Add one for each of them first, or keep Print only.` };
            }
        }
        // The check-in window is validated against the schedule that will be in force after this update
        if (updateData.admission !== undefined || updateData.schedule) {
            const admissionError = (0, admissionWindow_1.validateAdmissionInput)({ start: updateData.schedule?.start ?? existingEvent.schedule?.start, end: updateData.schedule?.end ?? existingEvent.schedule?.end }, updateData.admission !== undefined ? updateData.admission : existingEvent.admission);
            if (admissionError)
                throw { statusCode: 400, message: admissionError };
        }
        // An event cannot start before it was created, and must end after both its start and its creation
        if (updateData.schedule) {
            const created = existingEvent.createdAt ? new Date(existingEvent.createdAt).getTime() : NaN;
            const startMs = new Date(updateData.schedule.start ?? existingEvent.schedule?.start).getTime();
            const endMs = new Date(updateData.schedule.end ?? existingEvent.schedule?.end).getTime();
            if (!Number.isNaN(created) && !Number.isNaN(startMs) && startMs < created)
                throw { statusCode: 400, message: 'The event cannot start before it was created.' };
            if (!Number.isNaN(created) && !Number.isNaN(endMs) && endMs <= created)
                throw { statusCode: 400, message: 'The event must end after it was created.' };
            if (!Number.isNaN(startMs) && !Number.isNaN(endMs) && endMs <= startMs)
                throw { statusCode: 400, message: 'The event must end after it starts.' };
        }
        // Disallow updating organizerId, _id, createdAt and the locked rate
        delete updateData.organizerId;
        delete updateData._id;
        delete updateData.createdAt;
        delete updateData.pricing;
        await platformSettings_service_1.platformSettingsService.applyEventFeatureRules(updateData);
        const updatedEvent = await event_repository_1.eventRepository.updateByIdAndOrganizer(eventId, existingEvent.organizerId, updateData, expectedUpdatedAt);
        if (!updatedEvent) {
            // the version check is part of the update itself, so a save that lost the race to another one lands here
            if (expectedUpdatedAt) {
                const latest = await Event_1.Event.findById(eventId).select('updatedAt').lean();
                if (latest && latest.updatedAt && new Date(latest.updatedAt).getTime() !== expectedUpdatedAt.getTime())
                    throw Object.assign(new Error('EVENT_EDIT_CONFLICT'), { currentVersion: latest.updatedAt });
            }
            throw new Error('UPDATE_FAILED');
        }
        // an administrator changed the organizer's event: the organizer is told which event
        if (role === User_1.Role.ADMIN && String(existingEvent.organizerId) !== String(organizerId)) {
            await alert_service_1.alertService.notifyUser(existingEvent.organizerId, {
                type: 'EVENT',
                title: 'An administrator updated your event',
                message: `"${updatedEvent.title}" was changed by an administrator. Open the event to review the changes.`,
                entityType: 'Event',
                entityId: updatedEvent._id
            });
        }
        // the organizer's own edit: one notice for a run of saves, and none for the saves that finish creating a new event
        const madeAt = existingEvent.createdAt ? new Date(existingEvent.createdAt).getTime() : 0;
        if (String(existingEvent.organizerId) === String(organizerId) && Date.now() - madeAt > 2 * 60_000) {
            await alert_service_1.alertService.rollup([existingEvent.organizerId], { type: 'EVENT_UPDATED', entityType: 'Event', entityId: updatedEvent._id, windowMinutes: 10, title: 'Event updated', describe: () => `"${updatedEvent.title}" was updated.` });
        }
        return updatedEvent;
    }
    /**
     * Change only the check-in window. Unlike a general edit this is allowed after invitations went out: the window is
     * not printed on any card or pass, so changing it cannot make what guests received wrong, and organizers need to be
     * able to open earlier or extend on the day. Only a PUBLISHED event can be changed; the route audits it.
     */
    async updateAdmission(eventId, actor, admission) {
        if (actor.role !== User_1.Role.ADMIN && actor.role !== User_1.Role.ORGANIZER)
            throw new Error('FORBIDDEN');
        const event = await (0, eventAccess_1.findManageableEvent)(eventId, actor.userId, actor.role);
        if (!event)
            throw new Error('EVENT_NOT_FOUND');
        if (event.status !== Event_1.EventStatus.PUBLISHED)
            throw new Error('EVENT_CLOSED');
        // Merge over what is stored so a request may change one side only; null returns that side to its default
        const current = event.admission || {};
        const next = {
            opensAt: admission.opensAt !== undefined ? admission.opensAt : current.opensAt ?? null,
            closesAt: admission.closesAt !== undefined ? admission.closesAt : current.closesAt ?? null
        };
        const admissionError = (0, admissionWindow_1.validateAdmissionInput)(event.schedule, next);
        if (admissionError)
            throw { statusCode: 400, message: admissionError };
        const updated = await Event_1.Event.findOneAndUpdate({ _id: event._id, status: Event_1.EventStatus.PUBLISHED }, { $set: { admission: { opensAt: next.opensAt ? new Date(next.opensAt) : null, closesAt: next.closesAt ? new Date(next.closesAt) : null } } }, { returnDocument: 'after' });
        if (!updated)
            throw new Error('EVENT_CLOSED');
        return updated;
    }
    /**
     * Cancels an event. Terminal: nothing in the app can bring a cancelled event back (a replacement event must be
     * created instead). History is untouched; only the status changes and the guests who were invited are queued to be told.
     *
     * Idempotent: cancelling a cancelled event changes nothing and creates no second set of notices (enqueueing is
     * keyed on guest, so repeating it can only add notices that are genuinely missing).
     */
    async cancelEvent(eventId, actor, reason) {
        if (actor.role !== User_1.Role.ADMIN && actor.role !== User_1.Role.ORGANIZER)
            throw new Error('FORBIDDEN');
        const existing = await (0, eventAccess_1.findManageableEvent)(eventId, actor.userId, actor.role);
        if (!existing)
            throw new Error('EVENT_NOT_FOUND');
        if (existing.status === Event_1.EventStatus.COMPLETED)
            throw new Error('INVALID_TRANSITION');
        // an event that is already over is deleted, not cancelled (cancelling would tell its guests it was called off)
        if (existing.status !== Event_1.EventStatus.CANCELLED && (0, eventLifecycle_1.eventHasEnded)(existing))
            throw new Error('INVALID_TRANSITION');
        const cleanReason = typeof reason === 'string' ? reason.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 500) || undefined : undefined;
        let alreadyCancelled = existing.status === Event_1.EventStatus.CANCELLED;
        let event = existing;
        if (!alreadyCancelled) {
            // Conditional + atomic: the status, its metadata and the admission counter freeze change together, so a check-in
            // is either entirely before the cancellation or refused after it.
            const cancelled = await Event_1.Event.findOneAndUpdate({ _id: existing._id, status: { $in: [Event_1.EventStatus.PUBLISHED, Event_1.EventStatus.DRAFT] } }, [{ $set: {
                        status: Event_1.EventStatus.CANCELLED,
                        cancelledAt: new Date(),
                        cancelledBy: new mongoose_1.default.Types.ObjectId(actor.userId),
                        cancelledByRole: actor.role,
                        ...(cleanReason ? { cancellationReason: cleanReason } : {}),
                        finalAdmissionSeq: { $ifNull: ['$admissionSeq', 0] }
                    } }], { returnDocument: 'after', updatePipeline: true, timestamps: false });
            if (cancelled)
                event = cancelled;
            else {
                // lost a race with another cancel (fine) or with a close (not fine)
                const now = await Event_1.Event.findById(existing._id);
                if (!now)
                    throw new Error('EVENT_NOT_FOUND');
                if (now.status !== Event_1.EventStatus.CANCELLED)
                    throw new Error('INVALID_TRANSITION');
                alreadyCancelled = true;
                event = now;
            }
        }
        // who cancelled is told to the other side: the administrators when an organizer cancels, the organizer when an administrator does
        if (!alreadyCancelled) {
            const byAdmin = actor.role === User_1.Role.ADMIN;
            const content = {
                type: 'EVENT',
                title: 'Event cancelled',
                message: byAdmin
                    ? `"${event.title}" was cancelled by an administrator${cleanReason ? `: ${cleanReason}` : '.'}`
                    : `"${event.title}" was cancelled by its organizer${cleanReason ? `: ${cleanReason}` : '.'}`,
                entityType: 'Event',
                entityId: event._id
            };
            if (byAdmin)
                await alert_service_1.alertService.notifyUser(event.organizerId, content);
            else {
                await alert_service_1.alertService.notifyAdmins('eventCancelled', content, { email: false });
                await alert_service_1.alertService.notifyUser(event.organizerId, { ...content, message: `You cancelled "${event.title}"${cleanReason ? `: ${cleanReason}` : '.'}` });
            }
        }
        // Stored first, sent afterwards: a provider outage can never undo or block the cancellation
        const queued = await cancellationNotice_service_1.cancellationNoticeService.enqueueForEvent(event);
        if (queued.eligible > 0) {
            cancellationNotice_service_1.cancellationNoticeService.processEvent(event._id).catch((e) => console.error('Cancellation notice dispatch failed:', e?.message));
        }
        return { event, alreadyCancelled, notices: queued };
    }
    /** The event, for reading or retrying its cancellation notices: admin or the owning organizer only (never staff). */
    async findForNotices(eventId, actor) {
        if (actor.role !== User_1.Role.ADMIN && actor.role !== User_1.Role.ORGANIZER)
            throw new Error('FORBIDDEN');
        const event = await (0, eventAccess_1.findManageableEvent)(eventId, actor.userId, actor.role);
        if (!event)
            throw new Error('EVENT_NOT_FOUND');
        return event;
    }
    /**
     * Non-destructive close: PUBLISHED -> COMPLETED. Nothing is deleted; sessions, invitees, invitations, RSVPs,
     * check-ins, assignments, reports and audit entries all stay available. Admin may close any event, an organizer
     * only their own.
     */
    async closeEvent(eventId, actor) {
        if (actor.role !== User_1.Role.ADMIN && actor.role !== User_1.Role.ORGANIZER)
            throw new Error('FORBIDDEN_CLOSE');
        const event = await (0, eventAccess_1.findManageableEvent)(eventId, actor.userId, actor.role);
        if (!event)
            throw new Error('EVENT_NOT_FOUND');
        if (!(0, eventLifecycle_1.canTransition)(event.status, Event_1.EventStatus.COMPLETED))
            throw new Error('INVALID_TRANSITION');
        // Conditional update so two concurrent closes (or a close racing a cancel) cannot both win
        // One atomic update that also freezes the admission counter: every admission writes the same document inside its
        // own transaction, so a check-in and this close are strictly ordered (see checkIn.service `commitAdmission`).
        const closed = await Event_1.Event.findOneAndUpdate({ _id: event._id, status: Event_1.EventStatus.PUBLISHED }, [{ $set: { status: Event_1.EventStatus.COMPLETED, closedAt: new Date(), closedBy: new mongoose_1.default.Types.ObjectId(actor.userId), finalAdmissionSeq: { $ifNull: ['$admissionSeq', 0] } } }], { returnDocument: 'after', updatePipeline: true, timestamps: false });
        if (!closed)
            throw new Error('INVALID_TRANSITION');
        return closed;
    }
    /**
     * PERMANENT deletion of an event's operational data (admin only, irreversible). It is a separate operation from
     * closing: the event must already be over (end time passed, or closed), the caller must retype the event title, and the
     * event record itself is kept so reports of what existed remain attributable.
     */
    /**
     * "Delete event" for an event that is over or cancelled: the event itself and all of its data are removed for good (its guests,
     * sessions, invitations, check-ins, staff assignments, passes and notices, and its uploaded image). The owning organizer or an
     * admin, and only with the event title typed to confirm. Payments and invoices are kept (they carry the event's name), and so is
     * the audit trail, so who deleted what stays on record.
     */
    async deleteEventPermanently(eventId, actor, confirmTitle) {
        if (actor.role !== User_1.Role.ADMIN && actor.role !== User_1.Role.ORGANIZER)
            throw new Error('EVENT_NOT_FOUND');
        const event = await (0, eventAccess_1.findManageableEvent)(eventId, actor.userId, actor.role);
        if (!event)
            throw new Error('EVENT_NOT_FOUND');
        // past = closed, or its end time has passed (a cancelled event that is over counts too)
        const endAt = event.schedule?.end ? new Date(event.schedule.end).getTime() : NaN;
        const isPast = event.status === Event_1.EventStatus.COMPLETED || (!Number.isNaN(endAt) && endAt <= Date.now());
        const cancelled = event.status === Event_1.EventStatus.CANCELLED;
        if (!isPast && !cancelled)
            throw new Error('EVENT_NOT_CLOSED');
        if (!confirmTitle || confirmTitle.trim() !== String(event.title).trim())
            throw new Error('CONFIRMATION_REQUIRED');
        // deleting removes the cancellation messages still waiting to go out: the guests would never hear of it
        if (cancelled && (await CancellationNotice_1.CancellationNotice.exists({ eventId: event._id, $or: [{ 'email.status': { $in: ['PENDING', 'SENDING'] } }, { 'whatsapp.status': { $in: ['PENDING', 'SENDING'] } }] }))) {
            throw new Error('NOTICES_PENDING');
        }
        await assertNothingOwed(eventId);
        await Invoice_1.Invoice.updateMany({ eventId: event._id }, { $set: { eventName: event.title } }, { timestamps: false });
        await purgeOperationalData(eventId);
        const logoKey = event.media?.logoKey;
        if (typeof logoKey === 'string' && /^media:[0-9a-fA-F]{24}$/.test(logoKey)) {
            await (0, mediaStorage_1.deleteMedia)({ _id: logoKey.slice(6), purpose: Media_1.MediaPurpose.EVENT_LOGO });
        }
        await Event_1.Event.deleteOne({ _id: event._id });
        // (no link to the event: there is nothing left to open)
        const byOwner = String(event.organizerId) === String(actor.userId);
        await alert_service_1.alertService.notifyUser(event.organizerId, { type: 'EVENT', title: 'Event deleted', message: byOwner ? `You deleted "${event.title}" permanently.` : `"${event.title}" was deleted by an administrator.` });
        return { title: String(event.title) };
    }
    async cleanupEventOperationalData(eventId, actor, confirmTitle) {
        // 1. Authorization: Only ADMIN
        if (actor.role !== User_1.Role.ADMIN) {
            throw new Error('FORBIDDEN_CLEANUP');
        }
        // 2. Fetch Event
        const event = await Event_1.Event.findById(eventId);
        if (!event) {
            throw new Error('EVENT_NOT_FOUND');
        }
        // 3. Idempotency: If already cleared
        if (event.operationalDataCleared) {
            return {
                event,
                alreadyCleared: true,
                cleanedCounts: { sessions: 0, invitees: 0, invitations: 0, checkIns: 0, assignments: 0 }
            };
        }
        // 4. Only an event that is over (its end time has passed, or it was closed) can be purged
        if (!(0, eventLifecycle_1.eventHasEnded)(event)) {
            throw new Error('EVENT_NOT_CLOSED');
        }
        if (!confirmTitle || confirmTitle.trim() !== String(event.title).trim()) {
            throw new Error('CONFIRMATION_REQUIRED');
        }
        await assertNothingOwed(eventId);
        // 5. Delete the event's operational data. Not a transaction (it can be far larger than one should be), so the "cleared" mark is
        // written last: an interrupted purge is finished by repeating it. Accounts and the audit trail are kept.
        const { sessionRes, inviteeRes, invitationRes, checkInRes, assignmentRes } = await purgeOperationalData(eventId);
        event.operationalDataCleared = true;
        await event.save();
        return {
            event,
            alreadyCleared: false,
            cleanedCounts: {
                sessions: sessionRes.deletedCount || 0,
                invitees: inviteeRes.deletedCount || 0,
                invitations: invitationRes.deletedCount || 0,
                checkIns: checkInRes.deletedCount || 0,
                assignments: assignmentRes.deletedCount || 0,
            }
        };
    }
}
exports.EventService = EventService;
/** Deleting an event's guests would erase a Pay Later bill that is still unpaid */
async function assertNothingOwed(eventId) {
    const { billingService } = await Promise.resolve().then(() => __importStar(require('./billing.service')));
    if (await billingService.hasUnpaidPayLater(eventId))
        throw new Error('PAYMENT_PENDING');
}
/** Deletes everything an event's guests, sessions and passes are made of. Accounts and the audit trail are not touched. */
async function purgeOperationalData(eventId) {
    const eventObjId = new mongoose_1.default.Types.ObjectId(eventId);
    const [sessionRes, inviteeRes, invitationRes, checkInRes, assignmentRes] = await Promise.all([
        Session_1.Session.deleteMany({ eventId: eventObjId }),
        Invitee_1.Invitee.deleteMany({ eventId: eventObjId }).setOptions({ includeArchived: true }),
        Invitation_1.Invitation.deleteMany({ eventId: eventObjId }),
        CheckIn_1.CheckIn.deleteMany({ eventId: eventObjId }),
        SystemUserAssignment_1.SystemUserAssignment.deleteMany({ eventId: eventObjId }),
    ]);
    // Everything else that names the event's guests or their passes goes with them
    await Promise.all([
        InvitationJob_1.InvitationJob.deleteMany({ eventId: eventObjId }),
        CredentialEvent_1.CredentialEvent.deleteMany({ eventId: eventObjId }),
        CardNumber_1.CardNumber.deleteMany({ eventId: eventObjId }),
        PassNotice_1.PassNotice.deleteMany({ eventId: eventObjId }),
        CancellationNotice_1.CancellationNotice.deleteMany({ eventId: eventObjId }),
        InviteeSet_1.InviteeSet.deleteMany({ eventId: eventObjId }),
        Notification_1.Notification.deleteMany({ entityType: 'Event', entityId: eventObjId }),
    ]);
    return { sessionRes, inviteeRes, invitationRes, checkInRes, assignmentRes };
}
exports.eventService = new EventService();
