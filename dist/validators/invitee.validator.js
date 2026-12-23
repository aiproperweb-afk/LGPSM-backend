"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.bulkDeleteInviteesSchema = exports.removeFromSessionSchema = exports.bulkUpdateSessionAccessSchema = exports.updateSessionAccessSchema = exports.updateInviteeSchema = exports.createInviteeSchema = void 0;
const zod_1 = require("zod");
const phone_validator_1 = require("./phone.validator");
const text_1 = require("./text");
const guestCount_1 = require("../utils/guestCount");
const guestCount = zod_1.z.number({ message: 'No of Guests must be a number' }).int('No of Guests must be a whole number').min(1, 'No of Guests must be at least 1').max(guestCount_1.MAX_GUESTS_PER_PASS, `No of Guests can be at most ${guestCount_1.MAX_GUESTS_PER_PASS}`).optional();
exports.createInviteeSchema = zod_1.z.object({
    body: zod_1.z.object({
        name: (0, text_1.personNameSchema)(1, 100, 'Name is required', 'Name must be 100 characters or less'),
        email: zod_1.z.string().trim().toLowerCase().email('Invalid email address').optional().or(zod_1.z.literal('')),
        mobile: phone_validator_1.optionalPhoneSchema,
        companyName: zod_1.z.string().trim().max(200, 'Company must be 200 characters or less').optional(),
        company: zod_1.z.string().trim().max(200, 'Company must be 200 characters or less').optional(),
        professionalIdentity: zod_1.z.string().trim().max(100).optional(),
        secondaryIdentity: zod_1.z.string().trim().max(100).optional(),
        foodType: zod_1.z.enum(['VEG', 'NON_VEG', 'NONE']).optional(),
        guestCount,
        dietaryPreference: zod_1.z.string().max(200).optional(),
        sessionAccess: zod_1.z.array(zod_1.z.object({
            sessionId: zod_1.z.string().regex(/^[0-9a-fA-F]{24}$/, 'Invalid session ID'),
            allowed: zod_1.z.boolean().optional().default(true)
        })).max(500).optional()
    }).refine(data => !!(data.email || data.mobile), {
        message: 'Either email or mobile must be provided',
        path: ['email']
    })
});
exports.updateInviteeSchema = zod_1.z.object({
    body: zod_1.z.object({
        name: (0, text_1.personNameSchema)(1, 100, 'Name is required', 'Name must be 100 characters or less').optional(),
        email: zod_1.z.string().trim().toLowerCase().email('Invalid email address').optional().or(zod_1.z.literal('')),
        mobile: phone_validator_1.optionalPhoneSchema,
        companyName: zod_1.z.string().trim().max(200, 'Company must be 200 characters or less').optional(),
        company: zod_1.z.string().trim().max(200, 'Company must be 200 characters or less').optional(),
        professionalIdentity: zod_1.z.string().trim().max(100).optional(),
        secondaryIdentity: zod_1.z.string().trim().max(100).optional(),
        foodType: zod_1.z.enum(['VEG', 'NON_VEG', 'NONE']).optional(),
        guestCount,
        dietaryPreference: zod_1.z.string().max(200).optional(),
        rsvpStatus: zod_1.z.enum(['PENDING', 'ACCEPTED', 'DECLINED']).optional(),
        sessionAccess: zod_1.z.array(zod_1.z.object({
            sessionId: zod_1.z.string().regex(/^[0-9a-fA-F]{24}$/, 'Invalid session ID'),
            allowed: zod_1.z.boolean().optional().default(true)
        })).max(500).optional()
    })
});
exports.updateSessionAccessSchema = zod_1.z.object({
    body: zod_1.z.object({
        sessionAccess: zod_1.z.array(zod_1.z.object({
            sessionId: zod_1.z.string().regex(/^[0-9a-fA-F]{24}$/, 'Invalid session ID'),
            allowed: zod_1.z.boolean()
        }))
    })
});
exports.bulkUpdateSessionAccessSchema = zod_1.z.object({
    body: zod_1.z.object({
        inviteeIds: zod_1.z.array(zod_1.z.string().regex(/^[0-9a-fA-F]{24}$/, 'Invalid invitee ID')).min(1, 'At least one invitee required').max(5000, 'Too many invitees in one request'),
        sessionAccess: zod_1.z.array(zod_1.z.object({
            sessionId: zod_1.z.string().regex(/^[0-9a-fA-F]{24}$/, 'Invalid session ID'),
            allowed: zod_1.z.boolean()
        }))
    })
});
exports.removeFromSessionSchema = zod_1.z.object({
    body: zod_1.z.object({
        sessionId: zod_1.z.string().regex(/^[0-9a-fA-F]{24}$/, 'Invalid session ID'),
        inviteeIds: zod_1.z.array(zod_1.z.string().regex(/^[0-9a-fA-F]{24}$/, 'Invalid invitee ID')).min(1, 'At least one invitee required').max(5000, 'Too many invitees in one request')
    })
});
// Delete many guests of one event in one request (Select all, then Delete). The reason and channels are the single delete's.
exports.bulkDeleteInviteesSchema = zod_1.z.object({
    body: zod_1.z.object({
        inviteeIds: zod_1.z.array(zod_1.z.string().regex(/^[0-9a-fA-F]{24}$/, 'Invalid invitee ID')).min(1, 'At least one invitee required').max(1000, 'Too many invitees in one request: delete them in groups of up to 1000'),
        reason: zod_1.z.string().max(500).optional(),
        notify: zod_1.z.object({ email: zod_1.z.boolean().optional(), whatsapp: zod_1.z.boolean().optional() }).optional()
    })
});
