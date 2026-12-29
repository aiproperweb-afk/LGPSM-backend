"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.retryAfterMs = exports.ProviderBusy = void 0;
exports.callProvider = callProvider;
/**
 * Calling a mail or WhatsApp service that may say "too fast". A refusal of that kind means the message was NOT accepted, so asking again is
 * safe; any other failure (a timeout above all) may have gone out and is never repeated here, or a guest could get it twice.
 */
class ProviderBusy extends Error {
    retryAfterMs;
    constructor(message, retryAfterMs) {
        super(message);
        this.retryAfterMs = retryAfterMs;
    }
}
exports.ProviderBusy = ProviderBusy;
/** What a `Retry-After` header asks for, in milliseconds */
const retryAfterMs = (header) => {
    const seconds = Number(header);
    return header && Number.isFinite(seconds) && seconds >= 0 ? seconds * 1000 : undefined;
};
exports.retryAfterMs = retryAfterMs;
const TRIES = 5;
const LONGEST_WAIT_MS = 30_000;
const pausedUntil = new Map();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/**
 * `patient` is for a large send: when the service asks to slow down, every guest still waiting slows down together (each trying on its own
 * would only prolong the refusal). A single message somebody is waiting for, such as a sign-in code, is tried once more and no longer.
 */
async function callProvider(name, call, patient = false) {
    for (let attempt = 1;; attempt++) {
        if (patient)
            for (let wait; (wait = (pausedUntil.get(name) ?? 0) - Date.now()) > 0;)
                await sleep(wait + Math.random() * 250);
        try {
            return await call();
        }
        catch (err) {
            if (!(err instanceof ProviderBusy) || attempt >= (patient ? TRIES : 2))
                throw err;
            const wait = Math.min(err.retryAfterMs ?? 500 * 2 ** attempt, patient ? LONGEST_WAIT_MS : 2_000);
            if (patient)
                pausedUntil.set(name, Math.max(pausedUntil.get(name) ?? 0, Date.now() + wait));
            else
                await sleep(wait);
        }
    }
}
