"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.withSharedLock = withSharedLock;
const crypto_1 = __importDefault(require("crypto"));
const mongoose_1 = __importStar(require("mongoose"));
/**
 * A lock every server instance respects, kept in the database. The holder renews it while it works; if its server dies, the lock runs out by
 * itself after `LEASE_MS` and the next one waiting takes over. Times are the database's own, so servers with different clocks agree.
 */
const LEASE_MS = 30_000;
const LockSchema = new mongoose_1.Schema({ _id: { type: String }, owner: String, expiresAt: Date }, { versionKey: false });
const Lock = mongoose_1.default.model('SharedLock', LockSchema);
const until = (leaseMs) => ({ $add: ['$$NOW', leaseMs] });
/** Takes the lock if nobody has it, or if whoever had it let it run out. One atomic step, so two servers can never both get it. */
async function take(name, owner, leaseMs) {
    const free = { $lt: [{ $ifNull: ['$expiresAt', new Date(0)] }, '$$NOW'] };
    try {
        const now = await Lock.collection.findOneAndUpdate({ _id: name }, [{ $set: { owner: { $cond: [free, owner, '$owner'] }, expiresAt: { $cond: [free, until(leaseMs), '$expiresAt'] } } }], { upsert: true, returnDocument: 'after' });
        return now?.owner === owner;
    }
    catch (e) {
        if (e?.code === 11000)
            return false; // someone else created it at the same moment
        throw e;
    }
}
async function withSharedLock(name, fn, leaseMs = LEASE_MS) {
    if (mongoose_1.default.connection.readyState === mongoose_1.default.ConnectionStates.disconnected)
        return fn(); // no database: nothing can be written, and `fn` reports that itself
    const owner = crypto_1.default.randomUUID();
    for (let wait = 25; !(await take(name, owner, leaseMs)); wait = Math.min(wait * 1.5, 400))
        await new Promise((r) => setTimeout(r, wait * (0.5 + Math.random())));
    const renew = setInterval(() => {
        Lock.collection.updateOne({ _id: name, owner }, [{ $set: { expiresAt: until(leaseMs) } }]).catch(() => undefined);
    }, leaseMs / 3);
    renew.unref();
    try {
        return await fn();
    }
    finally {
        clearInterval(renew);
        // (not released because the database is away: it runs out by itself)
        await Lock.collection.deleteOne({ _id: name, owner }).catch(() => undefined);
    }
}
