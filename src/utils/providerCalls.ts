/**
 * Calling a mail or WhatsApp service that may say "too fast". A refusal of that kind means the message was NOT accepted, so asking again is
 * safe; any other failure (a timeout above all) may have gone out and is never repeated here, or a guest could get it twice.
 */
export class ProviderBusy extends Error {
  constructor(message: string, readonly retryAfterMs?: number) { super(message); }
}

/** What a `Retry-After` header asks for, in milliseconds */
export const retryAfterMs = (header: string | null | undefined): number | undefined => {
  const seconds = Number(header);
  return header && Number.isFinite(seconds) && seconds >= 0 ? seconds * 1000 : undefined;
};

const TRIES = 5;
const LONGEST_WAIT_MS = 30_000;
const pausedUntil = new Map<string, number>();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * `patient` is for a large send: when the service asks to slow down, every guest still waiting slows down together (each trying on its own
 * would only prolong the refusal). A single message somebody is waiting for, such as a sign-in code, is tried once more and no longer.
 */
export async function callProvider<T>(name: string, call: () => Promise<T>, patient = false): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    if (patient) for (let wait; (wait = (pausedUntil.get(name) ?? 0) - Date.now()) > 0;) await sleep(wait + Math.random() * 250);
    try {
      return await call();
    } catch (err) {
      if (!(err instanceof ProviderBusy) || attempt >= (patient ? TRIES : 2)) throw err;
      const wait = Math.min(err.retryAfterMs ?? 500 * 2 ** attempt, patient ? LONGEST_WAIT_MS : 2_000);
      if (patient) pausedUntil.set(name, Math.max(pausedUntil.get(name) ?? 0, Date.now() + wait));
      else await sleep(wait);
    }
  }
}
