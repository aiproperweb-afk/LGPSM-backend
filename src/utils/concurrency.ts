/**
 * Runs `worker` over `items` with at most `limit` in flight at once and returns the results in the order of `items`
 * (not in completion order). A worker that throws rejects the whole call, like a plain loop would. Once `stop` says so no further item is
 * started; the ones left out have no result.
 */
export async function mapLimit<T, R>(items: readonly T[], limit: number, worker: (item: T, index: number) => Promise<R>, stop: () => boolean = () => false): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const lane = async () => {
    while (next < items.length && !stop()) {
      const index = next++;
      results[index] = await worker(items[index], index);
    }
  };
  await Promise.all(Array.from({ length: Math.min(Math.max(1, limit), items.length) }, lane));
  return results;
}
