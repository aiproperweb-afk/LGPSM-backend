import type { NextFunction, Request, Response } from 'express';
import { kv } from '../infra/kv';
import rateLimit, { Options, ipKeyGenerator } from 'express-rate-limit';
import { securityEvent } from '../utils/securityLog';
import { KvRateLimitStore } from '../infra/kv/rateLimitStore';

// Records every throttled request as a security event, then answers exactly as the default handler would
const logged = (limiter: string) => (req: any, res: any, _next: any, options: Options) => {
  securityEvent('RATE_LIMITED', req, { limiter });
  res.status(options.statusCode).send(options.message);
};

const skipInTest = () => process.env.NODE_ENV === 'test' && process.env.ENABLE_RATE_LIMIT_TESTS !== 'true';

/**
 * 20 requests per 15 minutes per IP: registration and password recovery. Sign-in and token refresh have limits of their own below:
 * many people share one address at a venue or an office, and refusing a refresh there would sign door staff out mid-event.
 */
export const authRateLimiter = rateLimit({
  handler: logged('authRateLimiter'),
  store: new KvRateLimitStore('authRateLimiter'),
  windowMs: 15 * 60 * 1000,
  max: 20,
  message: { success: false, message: 'Too many requests from this IP, please try again after 15 minutes' },
  standardHeaders: true,
  legacyHeaders: false,
  skip: skipInTest,
});

/** Sign-in, per network: generous, because a whole staff team may sign in from one venue connection at once. */
export const loginIpLimiter = rateLimit({
  handler: logged('loginIpLimiter'),
  store: new KvRateLimitStore('loginIpLimiter'),
  windowMs: 15 * 60 * 1000,
  max: 1500,
  message: { success: false, message: 'Too many sign-in attempts from this network. Please try again in 15 minutes.' },
  standardHeaders: true,
  legacyHeaders: false,
  skip: skipInTest,
});

/**
 * Counts, per network, only requests that were refused, and only once they have been: many people doing the right thing at the same moment
 * from one venue or one mobile carrier are never mistaken for somebody guessing.
 */
const refusalLimiter = (name: string, max: number, windowMs: number, message: string) => async (req: Request, res: Response, next: NextFunction) => {
  if (skipInTest()) return next();
  const key = `${name}:${ipKeyGenerator(req.ip || '')}`;
  try {
    if (Number(await kv.get(key)) >= max) {
      securityEvent('RATE_LIMITED', req, { limiter: name });
      res.setHeader('Retry-After', String(windowMs / 1000));
      return res.status(429).json({ success: false, message });
    }
  } catch { /* the limit is a safeguard: its own failure never stops anybody */ }
  res.on('finish', () => { if (res.statusCode >= 400 && res.statusCode < 500 && res.statusCode !== 429) void kv.incr(key, windowMs).catch(() => undefined); });
  return next();
};

/** Failed sign-ins: 150 per 15 minutes, whichever accounts they were for */
export const loginFailureLimiter = refusalLimiter('loginFailureLimiter', 150, 15 * 60 * 1000, 'Too many failed sign-in attempts from this network. Please try again in 15 minutes.');

const loginIdentifier = (req: any) => String(req.body?.email || req.body?.phone || '').trim().toLowerCase().slice(0, 200);

/** Failed sign-ins for one account from one address: stops password guessing without letting a stranger lock the person out everywhere. */
export const loginAccountLimiter = rateLimit({
  handler: logged('loginAccountLimiter'),
  store: new KvRateLimitStore('loginAccountLimiter'),
  windowMs: 15 * 60 * 1000,
  max: 10,
  keyGenerator: (req: any) => `${loginIdentifier(req)}|${ipKeyGenerator(req.ip)}`,
  skipSuccessfulRequests: true,
  message: { success: false, message: 'Too many failed sign-in attempts for this account. Please try again in 15 minutes.' },
  standardHeaders: true,
  legacyHeaders: false,
  skip: skipInTest,
});

/** Token refresh: every signed-in device does this every few minutes, so the ceiling only stops floods. */
export const refreshRateLimiter = rateLimit({
  handler: logged('refreshRateLimiter'),
  store: new KvRateLimitStore('refreshRateLimiter'),
  windowMs: 15 * 60 * 1000,
  max: 1000,
  message: { success: false, message: 'Too many requests from this network. Please try again shortly.' },
  standardHeaders: true,
  legacyHeaders: false,
  skip: skipInTest,
});

/**
 * Strict limiter for OTP verification — 10 attempts per 10 minutes per IP.
 * This is separate from the account-level attempt counter in the service layer.
 */
export const verifyEmailRateLimiter = rateLimit({
  handler: logged('verifyEmailRateLimiter'),
  store: new KvRateLimitStore('verifyEmailRateLimiter'),
  windowMs: 10 * 60 * 1000,
  max: 10,
  message: { success: false, message: 'Too many verification attempts. Please try again in 10 minutes.' },
  standardHeaders: true,
  legacyHeaders: false,
  skip: skipInTest,
});

/**
 * Resend limiter — 5 resend requests per 10 minutes per IP.
 * The 60-second account-level cooldown is enforced separately in the service.
 */
export const resendVerificationRateLimiter = rateLimit({
  handler: logged('resendVerificationRateLimiter'),
  store: new KvRateLimitStore('resendVerificationRateLimiter'),
  windowMs: 10 * 60 * 1000,
  max: 5,
  message: { success: false, message: 'Too many resend requests. Please try again in 10 minutes.' },
  standardHeaders: true,
  legacyHeaders: false,
  skip: skipInTest,
});

/** Changing the address of a pending sign-up: it sends mail and takes a password, so it is limited like a resend */
const perAddress = (name: string, max: number, windowMs: number, message: string) => rateLimit({
  handler: logged(name),
  store: new KvRateLimitStore(name),
  windowMs,
  max,
  message: { success: false, message },
  standardHeaders: true,
  legacyHeaders: false,
  skip: skipInTest,
});

// Text messages cost money and can be abused: asking for one is limited more tightly than typing it in
export const phoneSendLimiter = perAddress('phoneSendLimiter', 8, 10 * 60 * 1000, 'Too many code requests. Please try again in 10 minutes.');
export const phoneVerifyLimiter = perAddress('phoneVerifyLimiter', 15, 10 * 60 * 1000, 'Too many verification attempts. Please try again in 10 minutes.');
export const recoveryLimiter = perAddress('recoveryLimiter', 6, 15 * 60 * 1000, 'Too many recovery requests. Please try again in 15 minutes.');

export const changePendingEmailRateLimiter = rateLimit({
  handler: logged('changePendingEmailRateLimiter'),
  store: new KvRateLimitStore('changePendingEmailRateLimiter'),
  windowMs: 10 * 60 * 1000,
  max: 8,
  message: { success: false, message: 'Too many attempts. Please try again in 10 minutes.' },
  standardHeaders: true,
  legacyHeaders: false,
  skip: skipInTest,
});

/**
 * Public contact form, two layers (in-memory stores: per server instance, which matches the single
 * Render instance this API runs on). Both are skipped under test unless a test opts in with
 * ENABLE_RATE_LIMIT_TESTS, so rate limiting itself can be tested without slowing other suites.
 *
 * - Attempts: 30 requests / 15 min / IP counting everything, so invalid-payload hammering is bounded.
 * - Submissions: 5 / 15 min / IP counting only requests that were accepted (skipFailedRequests), so a
 *   visitor correcting validation mistakes is not locked out.
 */
export const contactAttemptLimiter = rateLimit({
  handler: logged('contactAttemptLimiter'),
  store: new KvRateLimitStore('contactAttemptLimiter'),
  windowMs: 15 * 60 * 1000,
  max: 30,
  message: { success: false, message: 'Too many requests from this network. Please try again in 15 minutes.' },
  standardHeaders: true,
  legacyHeaders: false,
  skip: skipInTest,
});

export const contactRateLimiter = rateLimit({
  handler: logged('contactRateLimiter'),
  store: new KvRateLimitStore('contactRateLimiter'),
  windowMs: 15 * 60 * 1000,
  max: 5,
  message: { success: false, message: 'Too many messages sent from this network. Please try again in 15 minutes.' },
  standardHeaders: true,
  legacyHeaders: false,
  skipFailedRequests: true,
  skip: skipInTest,
});

/**
 * Public invitation pages and RSVP (token in the URL). Tokens are 256-bit random so guessing is not
 * feasible; this bounds scraping and request floods against an unauthenticated route. The ceiling is
 * generous because many guests can share one venue network.
 */
export const publicInvitationLimiter = rateLimit({
  handler: logged('publicInvitationLimiter'),
  store: new KvRateLimitStore('publicInvitationLimiter'),
  windowMs: 15 * 60 * 1000,
  // A whole audience can sit behind one venue network or one carrier address, and a page open costs 2 requests (the page and its card)
  max: 6000,
  message: { success: false, message: 'Too many requests from this network. Please try again later.' },
  standardHeaders: true,
  legacyHeaders: false,
  skip: skipInTest,
});

/** Guessing links: only lookups that failed (unknown or expired token) are counted here, so real guests are never slowed by it. */
export const publicInvitationMissLimiter = refusalLimiter('publicInvitationMissLimiter', 60, 15 * 60 * 1000, 'Too many requests from this network. Please try again later.');

/**
 * Live card preview in the Add Event form: rendering an image is far more expensive than a normal request, and the
 * form asks again as the organizer types (debounced), so the ceiling allows steady typing but not a flood.
 */
export const cardPreviewLimiter = rateLimit({
  handler: logged('cardPreviewLimiter'),
  store: new KvRateLimitStore('cardPreviewLimiter'),
  windowMs: 60 * 1000,
  max: 60,
  message: { success: false, message: 'Too many preview requests. Please wait a moment.' },
  standardHeaders: true,
  legacyHeaders: false,
  skip: skipInTest,
});

// Keyed by the signed-in user (these routes always sit behind authenticate), so one organizer cannot spend another's allowance
const perUser = (req: any) => req.user?.userId || ipKeyGenerator(req.ip);

/** Starting a generation costs real provider quota: 10 requests per hour per user (the per-day quota is enforced by the service). */
export const templateGenerationLimiter = rateLimit({
  handler: logged('templateGenerationLimiter'),
  store: new KvRateLimitStore('templateGenerationLimiter'),
  windowMs: 60 * 60 * 1000,
  max: 10,
  keyGenerator: perUser,
  message: { success: false, code: 'RATE_LIMITED', message: 'Too many design requests. Please wait before generating again.' },
  standardHeaders: true,
  legacyHeaders: false,
  skip: skipInTest,
});

/** Status polling and previews: generous, because the apps poll while a design is being made. */
export const templateGenerationReadLimiter = rateLimit({
  handler: logged('templateGenerationReadLimiter'),
  store: new KvRateLimitStore('templateGenerationReadLimiter'),
  windowMs: 60 * 1000,
  max: 120,
  keyGenerator: perUser,
  message: { success: false, code: 'RATE_LIMITED', message: 'Too many requests. Please wait a moment.' },
  standardHeaders: true,
  legacyHeaders: false,
  skip: skipInTest,
});

/** The text areas editor redraws its preview after every change, so it is allowed more than other renders. */
export const textAreaPreviewLimiter = rateLimit({
  handler: logged('textAreaPreviewLimiter'),
  store: new KvRateLimitStore('textAreaPreviewLimiter'),
  windowMs: 60 * 1000,
  max: 60,
  keyGenerator: perUser,
  message: { success: false, message: 'Too many image requests. Please wait a moment.' },
  standardHeaders: true,
  legacyHeaders: false,
  skip: skipInTest,
});

/** Full-size renders are heavier than previews. */
export const templateRenderLimiter = rateLimit({
  handler: logged('templateRenderLimiter'),
  store: new KvRateLimitStore('templateRenderLimiter'),
  windowMs: 60 * 1000,
  max: 20,
  keyGenerator: perUser,
  message: { success: false, message: 'Too many image requests. Please wait a moment.' },
  standardHeaders: true,
  legacyHeaders: false,
  skip: skipInTest,
});

const perUserLimiter = (name: string, max: number, windowMs: number, message: string) => rateLimit({
  handler: logged(name),
  windowMs,
  max,
  keyGenerator: perUser,
  message: { success: false, code: 'RATE_LIMITED', message },
  standardHeaders: true,
  legacyHeaders: false,
  skip: skipInTest,
});

/** Door scanning: far above what one person can scan, it only bounds a runaway client or a stolen session probing passes. */
export const checkInLimiter = perUserLimiter('checkInLimiter', 300, 60 * 1000, 'Too many check-in requests. Please wait a moment.');
/** Sending messages costs money and reputation with the mail provider. */
export const invitationSendLimiter = perUserLimiter('invitationSendLimiter', 60, 60 * 1000, 'Too many send requests. Please wait a moment.');
/** Revoke and replace each send a message to a guest. */
export const credentialActionLimiter = perUserLimiter('credentialActionLimiter', 60, 60 * 1000, 'Too many access-pass changes. Please wait a moment.');
/** Parsing a spreadsheet is the most expensive thing a request can ask for. */
export const importLimiter = perUserLimiter('importLimiter', 30, 60 * 1000, 'Too many uploads. Please wait a moment.');
/** Uploads are kept in the database, so they are bounded per account. */
export const mediaUploadLimiter = perUserLimiter('mediaUploadLimiter', 30, 15 * 60 * 1000, 'Too many image uploads. Please wait a few minutes.');
