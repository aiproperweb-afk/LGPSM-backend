import { z } from 'zod';
import { InvitationStatus, RsvpStatus } from '../models/Invitee';
import { optionalPhoneSchema } from './phone.validator';
import { personNameSchema } from './text';
import { MAX_GUESTS_PER_PASS } from '../utils/guestCount';

const guestCount = z.number({ message: 'No of Guests must be a number' }).int('No of Guests must be a whole number').min(1, 'No of Guests must be at least 1').max(MAX_GUESTS_PER_PASS, `No of Guests can be at most ${MAX_GUESTS_PER_PASS}`).optional();

export const createInviteeSchema = z.object({
  body: z.object({
    name: personNameSchema(1, 100, 'Name is required', 'Name must be 100 characters or less'),
    email: z.string().trim().toLowerCase().email('Invalid email address').optional().or(z.literal('')),
    mobile: optionalPhoneSchema,
    companyName: z.string().trim().max(200, 'Company must be 200 characters or less').optional(),
    company: z.string().trim().max(200, 'Company must be 200 characters or less').optional(),
    professionalIdentity: z.string().trim().max(100).optional(),
    secondaryIdentity: z.string().trim().max(100).optional(),
    foodType: z.enum(['VEG', 'NON_VEG', 'NONE']).optional(),
    guestCount,
    dietaryPreference: z.string().max(200).optional(),
    sessionAccess: z.array(z.object({
      sessionId: z.string().regex(/^[0-9a-fA-F]{24}$/, 'Invalid session ID'),
      allowed: z.boolean().optional().default(true)
    })).max(500).optional()
  }).refine(data => !!(data.email || data.mobile), {
    message: 'Either email or mobile must be provided',
    path: ['email']
  })
});

export const updateInviteeSchema = z.object({
  body: z.object({
    name: personNameSchema(1, 100, 'Name is required', 'Name must be 100 characters or less').optional(),
    email: z.string().trim().toLowerCase().email('Invalid email address').optional().or(z.literal('')),
    mobile: optionalPhoneSchema,
    companyName: z.string().trim().max(200, 'Company must be 200 characters or less').optional(),
    company: z.string().trim().max(200, 'Company must be 200 characters or less').optional(),
    professionalIdentity: z.string().trim().max(100).optional(),
    secondaryIdentity: z.string().trim().max(100).optional(),
    foodType: z.enum(['VEG', 'NON_VEG', 'NONE']).optional(),
    guestCount,
    dietaryPreference: z.string().max(200).optional(),
    rsvpStatus: z.enum(['PENDING', 'ACCEPTED', 'DECLINED']).optional(),
    sessionAccess: z.array(z.object({
      sessionId: z.string().regex(/^[0-9a-fA-F]{24}$/, 'Invalid session ID'),
      allowed: z.boolean().optional().default(true)
    })).max(500).optional()
  })
});

export const updateSessionAccessSchema = z.object({
  body: z.object({
    sessionAccess: z.array(z.object({
      sessionId: z.string().regex(/^[0-9a-fA-F]{24}$/, 'Invalid session ID'),
      allowed: z.boolean()
    }))
  })
});

export const bulkUpdateSessionAccessSchema = z.object({
  body: z.object({
    inviteeIds: z.array(z.string().regex(/^[0-9a-fA-F]{24}$/, 'Invalid invitee ID')).min(1, 'At least one invitee required').max(5000, 'Too many invitees in one request'),
    sessionAccess: z.array(z.object({
      sessionId: z.string().regex(/^[0-9a-fA-F]{24}$/, 'Invalid session ID'),
      allowed: z.boolean()
    }))
  })
});

export const removeFromSessionSchema = z.object({
  body: z.object({
    sessionId: z.string().regex(/^[0-9a-fA-F]{24}$/, 'Invalid session ID'),
    inviteeIds: z.array(z.string().regex(/^[0-9a-fA-F]{24}$/, 'Invalid invitee ID')).min(1, 'At least one invitee required').max(5000, 'Too many invitees in one request')
  })
});

// Delete many guests of one event in one request (Select all, then Delete). The reason and channels are the single delete's.
export const bulkDeleteInviteesSchema = z.object({
  body: z.object({
    inviteeIds: z.array(z.string().regex(/^[0-9a-fA-F]{24}$/, 'Invalid invitee ID')).min(1, 'At least one invitee required').max(1000, 'Too many invitees in one request: delete them in groups of up to 1000'),
    reason: z.string().max(500).optional(),
    notify: z.object({ email: z.boolean().optional(), whatsapp: z.boolean().optional() }).optional()
  })
});
