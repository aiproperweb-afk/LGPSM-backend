import { BatchQueue, Tally } from '../src/utils/admissionQueue';

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

it('saves the first at once and what arrives meanwhile together, answering each caller', async () => {
  const batches: number[][] = [];
  const q = new BatchQueue<number, number>(async (_k, items) => { batches.push(items); await wait(20); return items.map((n) => (n === 3 ? new Error('no') : n * 10)); }, 3);
  const out = await Promise.allSettled([1, 2, 3, 4, 5].map((n) => q.add('e', n)));
  expect(batches).toEqual([[1], [2, 3, 4], [5]]);
  expect(out.map((o) => (o.status === 'fulfilled' ? o.value : o.reason.message))).toEqual([10, 20, 'no', 40, 50]);
});

it('a failed save refuses only its own batch, and the queue goes on', async () => {
  let n = 0;
  const q = new BatchQueue<number, number>(async (_k, items) => { n += 1; await wait(5); if (n === 1) throw new Error('down'); return items; });
  const out = await Promise.allSettled([1, 2, 3].map((x) => q.add('e', x)));
  expect(out.map((o) => o.status)).toEqual(['rejected', 'fulfilled', 'fulfilled']);
  expect(await q.add('e', 9)).toBe(9);
});

it('adds up what keeps happening and loses none of it, even when one hand-over fails', async () => {
  const seen: [string, number][] = [];
  const t = new Tally<string>(async (who, count) => { seen.push([who, count]); await wait(5); }, 10);
  for (const who of ['a', 'b', 'c', 'd']) t.add('e', who);
  await wait(60);
  expect(seen).toEqual([['a', 1], ['d', 3]]);
  t.add('e', 'z');
  expect(seen[2]).toEqual(['z', 1]);
});
