import crypto from 'crypto';
import mongoose, { Schema } from 'mongoose';

/**
 * A lock every server instance respects, kept in the database. The holder renews it while it works; if its server dies, the lock runs out by
 * itself after `LEASE_MS` and the next one waiting takes over. Times are the database's own, so servers with different clocks agree.
 */
const LEASE_MS = 30_000;
const LockSchema = new Schema({ _id: { type: String }, owner: String, expiresAt: Date }, { versionKey: false });
const Lock = mongoose.model<{ _id: string; owner: string; expiresAt: Date }>('SharedLock', LockSchema);

const until = (leaseMs: number) => ({ $add: ['$$NOW', leaseMs] });

/** Takes the lock if nobody has it, or if whoever had it let it run out. One atomic step, so two servers can never both get it. */
async function take(name: string, owner: string, leaseMs: number): Promise<boolean> {
  const free = { $lt: [{ $ifNull: ['$expiresAt', new Date(0)] }, '$$NOW'] };
  try {
    const now = await Lock.collection.findOneAndUpdate(
      { _id: name as any },
      [{ $set: { owner: { $cond: [free, owner, '$owner'] }, expiresAt: { $cond: [free, until(leaseMs), '$expiresAt'] } } }],
      { upsert: true, returnDocument: 'after' }
    );
    return now?.owner === owner;
  } catch (e: any) {
    if (e?.code === 11000) return false; // someone else created it at the same moment
    throw e;
  }
}

export async function withSharedLock<T>(name: string, fn: () => Promise<T>, leaseMs = LEASE_MS): Promise<T> {
  if (mongoose.connection.readyState === mongoose.ConnectionStates.disconnected) return fn(); // no database: nothing can be written, and `fn` reports that itself
  const owner = crypto.randomUUID();
  for (let wait = 25; !(await take(name, owner, leaseMs)); wait = Math.min(wait * 1.5, 400)) await new Promise((r) => setTimeout(r, wait * (0.5 + Math.random())));
  const renew = setInterval(() => {
    Lock.collection.updateOne({ _id: name as any, owner }, [{ $set: { expiresAt: until(leaseMs) } }]).catch(() => undefined);
  }, leaseMs / 3);
  renew.unref();
  try { return await fn(); } finally {
    clearInterval(renew);
    // (not released because the database is away: it runs out by itself)
    await Lock.collection.deleteOne({ _id: name as any, owner }).catch(() => undefined);
  }
}
