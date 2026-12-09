import { z } from 'zod';
import { optionalPhoneSchema } from './phone.validator';
import { personNameSchema, strongPasswordSchema } from './text';

// an Indian mobile number, with or without the country code or a leading 0
const MOBILE = /^(?:91|0)?\d{10}$/;
const mobileSchema = z.string().trim().regex(MOBILE, 'Enter your 10-digit mobile number');
const emailSchema = z.string().trim().toLowerCase().email('Invalid email format');
export const sixDigitCodeSchema = z.string().regex(/^\d{6}$/, 'Enter the 6-digit code');

export const registerSchema = z.object({
  fullName: personNameSchema(2, 120, 'Full name must be at least 2 characters', 'Full name is too long'),
  email: z.string().trim().toLowerCase().email('Invalid email format'),
  password: strongPasswordSchema,
  phone: optionalPhoneSchema,
  role: z.enum(['ADMIN', 'ORGANIZER', 'SYSTEM_USER']).optional(),
  organizationType: z.enum(['INDIVIDUAL', 'ORGANIZATION']).optional(),
  organizationName: z.string().transform((v) => v.replace(/\s+/g, ' ').trim()).pipe(z.string().max(150, 'Organization name is too long')).optional(),
  // How the organizer will send invitations (asked at signup); the send screen starts with this choice
  invitationChannel: z.enum(['EMAIL', 'WHATSAPP', 'BOTH']).optional(),
  // "web" or "app": a sign-up form where the mobile number is required (older app versions send neither)
  channel: z.enum(['web', 'app']).optional(),
  marketingConsent: z.boolean().optional(),
}).superRefine((data, ctx) => {
  if (data.channel && !MOBILE.test(data.phone || '')) {
    ctx.addIssue({ code: 'custom', path: ['phone'], message: 'Enter your 10-digit mobile number' });
  }
  if (data.organizationType === 'ORGANIZATION' && (data.organizationName?.length ?? 0) < 2) {
    ctx.addIssue({
      code: 'custom',
      path: ['organizationName'],
      message: 'Organization name must be at least 2 characters',
    });
  }
});

// Mobile number is the primary identifier; email remains a valid alternative.
// "At least one of the two" is enforced in authService.login(), not here —
// this route's validate() middleware doesn't surface a top-level `message`
// for Zod refine failures, only the raw field-error tree.
export const loginSchema = z.object({
  email: z.string().email('Invalid email format').optional(),
  phone: optionalPhoneSchema,
  password: z.string().min(1, 'Password is required'),
  role: z.enum(['ADMIN', 'ORGANIZER', 'SYSTEM_USER']).optional(),
});

export const refreshTokenSchema = z.object({
  refreshToken: z.string().min(1, 'Refresh token is required'),
});

export const forgotPasswordSchema = z.object({
  email: z.string().trim().toLowerCase().email('Invalid email format'),
  /** the portal asking, when an email is shared by several accounts (mobile app: SYSTEM_USER) */
  role: z.enum(['ADMIN', 'ORGANIZER', 'SYSTEM_USER']).optional(),
});

export const resetPasswordSchema = z.object({
  token: z.string().min(1, 'Reset token is required'),
  newPassword: strongPasswordSchema,
});

/** Validates the OTP submission from the verify-email page. */
export const verifyEmailSchema = z.object({
  email: z.string().email('Invalid email format'),
  code: z
    .string()
    .length(6, 'Verification code must be exactly 6 digits')
    .regex(/^\d{6}$/, 'Verification code must contain only digits'),
});

/** Validates a resend request. */
export const resendVerificationSchema = z.object({
  email: z.string().email('Invalid email format'),
});

/** "Change email address" on the sign-up code page: the address the code went to, the corrected one, and the password chosen in step 1 */
export const changePendingEmailSchema = z.object({
  email: z.string().email('Invalid email format'),
  newEmail: z.string().trim().email('Enter a valid email address'),
  password: z.string().min(1, 'Enter the password you chose'),
});

/** Validates the code submitted in the mobile "Forgot password" flow. */
export const verifyResetOtpSchema = z.object({
  email: z.string().email('Invalid email format'),
  code: z.string().regex(/^\d{4}$/, 'Enter the 4-digit code'),
  role: z.enum(['ADMIN', 'ORGANIZER', 'SYSTEM_USER']).optional(),
});

// "Sign in with Google": the signed ID token Google gives the browser (organizers only)
export const googleAuthSchema = z.object({ credential: z.string().min(20).max(8192) }).strict();

// The sign-up's mobile step
export const signupPhoneSchema = z.object({ email: emailSchema });
export const verifySignupPhoneSchema = z.object({ email: emailSchema, code: sixDigitCodeSchema });
export const changePendingPhoneSchema = z.object({ email: emailSchema, password: z.string().min(1, 'Enter the password you chose'), phone: mobileSchema });

// "Can't access your account?"
export const findAccountSchema = z.object({ phone: mobileSchema });
export const findAccountVerifySchema = z.object({ phone: mobileSchema, code: sixDigitCodeSchema });
export const lostEmailSchema = z
  .object({ email: emailSchema, recoveryEmail: emailSchema })
  .refine((d) => d.email !== d.recoveryEmail, { path: ['recoveryEmail'], message: 'Give a different email address you can still open' });
