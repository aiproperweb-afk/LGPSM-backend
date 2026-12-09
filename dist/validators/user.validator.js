"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.verificationCodeSchema = exports.changeEmailSchema = exports.changePasswordSchema = exports.updateUserSchema = exports.createUserSchema = exports.updateProfileSchema = void 0;
const zod_1 = require("zod");
const User_1 = require("../models/User");
const phone_validator_1 = require("./phone.validator");
const text_1 = require("./text");
exports.updateProfileSchema = zod_1.z.object({
    fullName: (0, text_1.personNameSchema)(2, 120, 'Full name must be at least 2 characters', 'Full name is too long').optional(),
    phone: phone_validator_1.optionalPhoneSchema,
    // Keys become part of a database update path, so only plain names are accepted
    profile: zod_1.z.record(zod_1.z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,63}$/, 'Invalid profile field'), zod_1.z.any()).optional(),
    // The organizer's organization, kept apart from their personal details (name, phone). Organizers and admins only.
    organization: zod_1.z.object({
        name: zod_1.z.string().trim().min(1, 'Organization name is required').max(150),
        phone: phone_validator_1.optionalPhoneSchema,
        whatsapp: phone_validator_1.optionalPhoneSchema,
        email: zod_1.z.string().trim().email('Enter a valid organization email').max(150).optional().or(zod_1.z.literal('')),
        address: zod_1.z.string().trim().max(300).optional(),
        website: zod_1.z.string().trim().max(200).regex(/^https?:\/\/[^\s]+$/i, 'Website must start with http:// or https://').optional().or(zod_1.z.literal('')),
        // optional, and not verified yet: only its shape is checked (a GST number is 15 letters and digits)
        gstNumber: zod_1.z.string().trim().regex(/^[0-9A-Za-z]{15}$/, 'A GST number has 15 letters and digits').optional().or(zod_1.z.literal(''))
    }).strict().optional()
}).strict().superRefine((d, ctx) => {
    const type = d.profile?.organizationType;
    if (type !== undefined && type !== 'INDIVIDUAL' && type !== 'ORGANIZATION') {
        ctx.addIssue({ code: zod_1.z.ZodIssueCode.custom, path: ['profile', 'organizationType'], message: 'Choose Individual or Organization' });
    }
});
exports.createUserSchema = zod_1.z.object({
    fullName: (0, text_1.personNameSchema)(2, 120, 'Full name must be at least 2 characters', 'Full name is too long'),
    email: zod_1.z.string().trim().toLowerCase().email('Invalid email address'),
    // Omit to have a password generated and emailed to the new account
    password: zod_1.z.string().min(8, 'Password must be at least 8 characters').optional(),
    phone: phone_validator_1.optionalPhoneSchema,
    role: zod_1.z.enum([User_1.Role.ADMIN, User_1.Role.ORGANIZER, User_1.Role.SYSTEM_USER]),
    // Admin only: the organizer a new staff account is added for
    organizerId: zod_1.z.string().regex(/^[0-9a-fA-F]{24}$/).optional(),
    profile: zod_1.z.object({
        organizationName: zod_1.z.string().max(150).optional(),
        organizationType: zod_1.z.enum(['INDIVIDUAL', 'ORGANIZATION']).optional(),
        logoKey: zod_1.z.string().max(200).optional(),
        invitationChannel: zod_1.z.enum(['EMAIL', 'WHATSAPP', 'BOTH']).optional()
    }).strict().optional()
}).strict().superRefine((d, ctx) => {
    if (d.role === User_1.Role.ORGANIZER && d.profile?.organizationType === 'ORGANIZATION' && !(d.profile.organizationName && d.profile.organizationName.trim().length >= 2)) {
        ctx.addIssue({ code: zod_1.z.ZodIssueCode.custom, path: ['profile', 'organizationName'], message: 'Enter the organization name' });
    }
});
exports.updateUserSchema = zod_1.z.object({
    fullName: (0, text_1.personNameSchema)(2, 120, 'Full name must be at least 2 characters', 'Full name is too long').optional(),
    email: zod_1.z.string().trim().toLowerCase().email('Invalid email address').optional(),
    phone: phone_validator_1.optionalPhoneSchema,
    password: zod_1.z.string().min(8, 'Password must be at least 8 characters').optional(),
    isActive: zod_1.z.boolean().optional(),
    profile: zod_1.z.object({
        organizationName: zod_1.z.string().max(150).optional(),
        organizationType: zod_1.z.enum(['INDIVIDUAL', 'ORGANIZATION']).optional(),
        logoKey: zod_1.z.string().max(200).optional(),
        invitationChannel: zod_1.z.enum(['EMAIL', 'WHATSAPP', 'BOTH']).optional()
    }).strict().optional()
}).strict().superRefine((d, ctx) => {
    if (d.profile?.organizationType === 'ORGANIZATION' && d.profile.organizationName !== undefined && d.profile.organizationName.trim().length < 2) {
        ctx.addIssue({ code: zod_1.z.ZodIssueCode.custom, path: ['profile', 'organizationName'], message: 'Enter the organization name' });
    }
});
exports.changePasswordSchema = zod_1.z.object({
    currentPassword: zod_1.z.string().min(1, 'Current password is required'),
    newPassword: text_1.strongPasswordSchema
}).strict();
// Changing the sign-in email (step 1 and 2) and verifying the mobile number on the profile
exports.changeEmailSchema = zod_1.z.object({ newEmail: zod_1.z.string().trim().toLowerCase().email('Enter a valid email address').max(150), password: zod_1.z.string().min(1, 'Enter your current password') }).strict();
exports.verificationCodeSchema = zod_1.z.object({ code: zod_1.z.string().regex(/^\d{6}$/, 'Enter the 6-digit code') }).strict();
