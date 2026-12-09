import { z } from 'zod';

/** One space between words, none at the start or end (whatever was typed or pasted) */
export const collapseSpaces = (value: string): string => value.replace(/\s+/g, ' ').trim();

const PERSON_NAME = /^\p{L}[\p{L}\p{M}.'’-]*(?: \p{L}[\p{L}\p{M}.'’-]*)*$/u;

/** A person's name: letters (any language), with . ' and - inside a word; single spaces between words. No digits or other symbols. */
export const personNameSchema = (min: number, max: number, minMessage: string, maxMessage: string) =>
  z.preprocess(
    (v) => (typeof v === 'string' ? collapseSpaces(v) : v),
    z.string().min(min, minMessage).max(max, maxMessage).regex(PERSON_NAME, 'A name can have only letters and single spaces (a dot, apostrophe or hyphen is fine inside a word).')
  );

/** The password rules for an account's own password (sign-up, reset, change): 8+ characters, a capital letter, a small letter, a number, a symbol, no spaces */
export const STRONG_PASSWORD_MESSAGE = 'Use at least 8 characters with a capital letter, a small letter, a number and a symbol (like @ or #). No spaces.';
export const strongPasswordSchema = z.string()
  .min(8, 'Password must be at least 8 characters.')
  .max(128, 'Password is too long.')
  .refine((p) => !/\s/.test(p), 'Password cannot have spaces.')
  .refine((p) => /[A-Z]/.test(p) && /[a-z]/.test(p) && /\d/.test(p) && /[^A-Za-z0-9\s]/.test(p), STRONG_PASSWORD_MESSAGE);
