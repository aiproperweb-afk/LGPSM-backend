"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.strongPasswordSchema = exports.STRONG_PASSWORD_MESSAGE = exports.personNameSchema = exports.collapseSpaces = void 0;
const zod_1 = require("zod");
/** One space between words, none at the start or end (whatever was typed or pasted) */
const collapseSpaces = (value) => value.replace(/\s+/g, ' ').trim();
exports.collapseSpaces = collapseSpaces;
const PERSON_NAME = /^\p{L}[\p{L}\p{M}.'’-]*(?: \p{L}[\p{L}\p{M}.'’-]*)*$/u;
/** A person's name: letters (any language), with . ' and - inside a word; single spaces between words. No digits or other symbols. */
const personNameSchema = (min, max, minMessage, maxMessage) => zod_1.z.preprocess((v) => (typeof v === 'string' ? (0, exports.collapseSpaces)(v) : v), zod_1.z.string().min(min, minMessage).max(max, maxMessage).regex(PERSON_NAME, 'A name can have only letters and single spaces (a dot, apostrophe or hyphen is fine inside a word).'));
exports.personNameSchema = personNameSchema;
/** The password rules for an account's own password (sign-up, reset, change): 8+ characters, a capital letter, a small letter, a number, a symbol, no spaces */
exports.STRONG_PASSWORD_MESSAGE = 'Use at least 8 characters with a capital letter, a small letter, a number and a symbol (like @ or #). No spaces.';
exports.strongPasswordSchema = zod_1.z.string()
    .min(8, 'Password must be at least 8 characters.')
    .max(128, 'Password is too long.')
    .refine((p) => !/\s/.test(p), 'Password cannot have spaces.')
    .refine((p) => /[A-Z]/.test(p) && /[a-z]/.test(p) && /\d/.test(p) && /[^A-Za-z0-9\s]/.test(p), exports.STRONG_PASSWORD_MESSAGE);
