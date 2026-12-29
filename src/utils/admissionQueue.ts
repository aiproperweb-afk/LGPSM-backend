/**
 * Gathers work that arrives at the same moment and has to change the same record, so it is saved together instead of competing.
 *
 * Every admission of an event updates that event (see checkIn.service `gated`). Three hundred scans at once, each in a transaction of its own,
 * kept colliding on that one record and starting again. Here the first scan is saved at once; the scans that arrive while it is being saved
 * wait and are saved together, in one transaction, as soon as it is done. One batch per key runs at a time; keys never wait for each other.
 *
 * This is only about speed: correctness still comes from the database, so several server instances can each run their own.
 */
export class BatchQueue<Item, Result> {
  private waiting = new Map<string, { item: Item; resolve: (r: Result) => void; reject: (e: unknown) => void }[]>();

  /** `run` answers for each item in order; an Error in its place refuses that item alone */
  constructor(private run: (key: string, items: Item[]) => Promise<(Result | Error)[]>, private maxBatch = 100) {}

  add(key: string, item: Item): Promise<Result> {
    return new Promise((resolve, reject) => {
      const entry = { item, resolve, reject };
      const queue = this.waiting.get(key);
      if (queue) { queue.push(entry); return; }
      this.waiting.set(key, [entry]);
      void this.drain(key);
    });
  }

  private async drain(key: string) {
    const queue = this.waiting.get(key)!;
    while (queue.length) {
      const batch = queue.splice(0, this.maxBatch);
      try {
        const answers = await this.run(key, batch.map((b) => b.item));
        batch.forEach((b, i) => { const a = answers[i]; if (a instanceof Error) b.reject(a); else b.resolve(a as Result); });
      } catch (e) {
        batch.forEach((b) => b.reject(e));
      }
    }
    this.waiting.delete(key);
  }
}

/**
 * Counts things that keep happening and hands the total over in one go: at once the first time, then at most every `pauseMs`.
 * Used for "N guests have checked in", which would otherwise rewrite one notification for every scan.
 */
export class Tally<Info> {
  private open = new Map<string, { count: number; info: Info }>();

  constructor(private flush: (info: Info, count: number) => Promise<void>, private pauseMs = 1000) {}

  add(key: string, info: Info) {
    const current = this.open.get(key);
    if (current) { current.count += 1; current.info = info; return; }
    this.open.set(key, { count: 1, info });
    void this.loop(key);
  }

  private async loop(key: string) {
    for (;;) {
      const state = this.open.get(key)!;
      if (!state.count) { this.open.delete(key); return; }
      const { count, info } = state;
      state.count = 0;
      await this.flush(info, count).catch(() => undefined);
      if (state.count) await new Promise((r) => { setTimeout(r, this.pauseMs).unref(); });
    }
  }
}
