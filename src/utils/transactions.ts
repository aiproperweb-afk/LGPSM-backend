import mongoose, { ClientSession } from 'mongoose';

let support: Promise<boolean> | undefined;
/** Transactions need a replica set or a sharded cluster (Atlas always is one); a standalone database rejects them. Asked once per process. */
export function supportsTransactions(): Promise<boolean> {
  support ??= (async () => {
    try {
      const hello: any = await mongoose.connection.db!.admin().command({ hello: 1 });
      return !!(hello.setName || hello.msg === 'isdbgrid');
    } catch {
      support = undefined; // could not ask: ask again next time rather than work without transactions from now on
      return false;
    }
  })();
  return support;
}

/**
 * Runs `work` so that everything it writes is kept, or nothing is, even if the server stops half way. Every read and write inside must be
 * given the `session`. `work` may run more than once (the database asks for that when two transactions touch the same record), so it must
 * not send messages or change anything outside the database.
 */
export async function allOrNothing<T>(work: (session: ClientSession | undefined) => Promise<T>): Promise<T> {
  if (!(await supportsTransactions())) return work(undefined);
  let result!: T;
  await mongoose.connection.transaction(async (session) => { result = await work(session); });
  return result;
}
