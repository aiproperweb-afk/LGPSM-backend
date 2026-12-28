"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.messageForStatus = messageForStatus;
exports.friendlyError = friendlyError;
exports.userMessage = userMessage;
/**
 * What a person may be told when something fails. Messages written for people ("This pass has already been used") are kept;
 * anything about how the system works (database, network stack, setup, code) is replaced by a plain sentence chosen by the status.
 */
const TECHNICAL = new RegExp([
    'mongo', 'mongoose', 'buffering timed out', 'E11000', 'cast to \\w+', 'objectid', 'path `', 'validation failed',
    'cannot (read|set|destructure)', 'is not (a function|defined|iterable)', '(is|of) (undefined|null)\\b', 'unexpected (token|end|character)', '\\bJSON\\b',
    'fetch failed', 'failed to fetch', 'network request failed', 'load failed', 'networkerror', 'request failed with status', 'status code \\d',
    'internal server error', 'bad gateway', '^service unavailable', 'gateway time', 'route not found', 'invalid token', '\\bjwt\\b',
    'database (connection|error|is)', 'server (configuration|config)\\b', 'not (been )?(configured|set up)', 'on (this|the) server\\b', 'environment variable',
    'api[ _-]?key', '\\bsmtp\\b', 'access token', 'oauth', 'developer_error', '\\(code \\w+\\)', 'timeout of', 'stack trace', 'call stack', '(email|payment|design|sms) provider', 'provider (is|could|did|returned|error)',
    'ENOENT', 'ECONN', 'ETIMEDOUT', 'ENOTFOUND', 'EAI_AGAIN', 'EACCES', 'socket (hang up|closed|error)', 'certificate (has|verify|signed)', 'self.signed certificate', 'localhost', '127\\.0\\.0\\.1', '\\.(t|j)sx?:\\d+', 'invalid \\w+ format',
].join('|'), 'i');
// error class names and CONSTANT_STYLE_CODES
const CODE_LIKE = /\b(TypeError|ReferenceError|SyntaxError|RangeError)\b|\b[A-Z]{2,}(_[A-Z0-9]+)+\b/;
function messageForStatus(status) {
    if (status === 0)
        return 'Could not connect. Please check your internet connection and try again.';
    if (status === 400 || status === 422)
        return 'Please check the details you entered and try again.';
    if (status === 401)
        return 'Your sign-in has expired. Please sign in again.';
    if (status === 403)
        return 'You do not have permission to do this.';
    if (status === 404)
        return 'This could not be found. It may have been removed.';
    if (status === 409)
        return 'This could not be saved because something has changed. Please refresh and try again.';
    if (status === 413)
        return 'That file is too large.';
    if (status === 415)
        return 'That file type is not supported.';
    if (status === 429)
        return 'Too many attempts. Please wait a moment and try again.';
    if (status && status >= 500)
        return 'Something went wrong on our side. Please try again in a moment.';
    return 'Something went wrong. Please try again.';
}
// the apps act on these exact words (they open the verification screens), and never show them
const SIGNALS = new Set(['EMAIL_NOT_VERIFIED', 'PHONE_NOT_VERIFIED', 'Invalid token']);
function friendlyError(message, status, fallback) {
    const text = typeof message === 'string' ? message.trim() : '';
    if (SIGNALS.has(text))
        return text;
    if (text && !TECHNICAL.test(text) && !CODE_LIKE.test(text))
        return text;
    return fallback || messageForStatus(status);
}
/** For a caught error of any kind: a programming error never shows its text */
function userMessage(error, fallback) {
    const e = error;
    if (e?.name === 'TypeError' || e?.name === 'ReferenceError' || e?.name === 'SyntaxError' || e?.name === 'RangeError')
        return fallback || messageForStatus();
    return friendlyError(typeof error === 'string' ? error : e?.message, e?.statusCode ?? e?.status, fallback);
}
