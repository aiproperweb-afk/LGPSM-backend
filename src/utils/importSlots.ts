/**
 * Lets a few heavy jobs run at once and makes the rest wait their turn, so many large uploads together neither fill the memory nor hold up
 * everybody else's requests (a check-in at the door above all). Nothing is ever refused: a job only starts a little later.
 * The smallest waiting job goes first, so a short guest list is not stuck behind long ones; and no job waits longer than `maxWaitMs`
 * (it then starts regardless), so neither a stream of small jobs nor a job that never ends can block the queue.
 */
export function createSlots(limit: number, maxWaitMs: number) {
  let running = 0;
  const waiting: { size: number; start: () => void }[] = [];

  const release = () => {
    running--;
    if (running >= limit || !waiting.length) return;
    let next = 0;
    for (let i = 1; i < waiting.length; i++) if (waiting[i].size < waiting[next].size) next = i; // equal sizes: first come, first served
    waiting.splice(next, 1)[0].start();
  };

  const acquire = (size: number): Promise<void> => {
    if (running < limit) { running++; return Promise.resolve(); }
    return new Promise((resolve) => {
      const job = { size, start: () => { clearTimeout(timer); running++; resolve(); } };
      const timer = setTimeout(() => {
        const at = waiting.indexOf(job);
        if (at !== -1) { waiting.splice(at, 1); job.start(); }
      }, maxWaitMs);
      waiting.push(job);
    });
  };

  return {
    async run<T>(size: number, job: () => Promise<T>): Promise<T> {
      await acquire(size);
      try { return await job(); } finally { release(); }
    }
  };
}

/** Excel uploads in progress: three at a time in one server process */
export const importSlots = createSlots(Number(process.env.IMPORT_SLOTS) || 3, 30_000);
