"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.importGuard = importGuard;
const kv_1 = require("../infra/kv");
/** An upload that has been "running" this long is taken to have died with its process, and the lock is let go */
const LOCK_MS = 5 * 60_000;
// Off under test unless a test opts in (like the other limits)
const skip = () => process.env.NODE_ENV === 'test' && process.env.ENABLE_RATE_LIMIT_TESTS !== 'true';
/**
 * One Excel upload at a time per person and event. A second upload that arrives while the first is still running is refused (409);
 * as soon as it has finished, another may follow, to the same session or any other, however long or short the first one took.
 */
async function importGuard(req, res, next) {
    if (skip())
        return next();
    // A preview (dry run) writes nothing, and the screen asks for both previews (add and replace) at the same moment: neither may block the
    // other. The multipart fields are read by now; the per-person upload limit still applies.
    if (String(req.body?.dryRun ?? req.query?.dryRun ?? '') === 'true')
        return next();
    const userId = req.user?.userId;
    if (!userId)
        return next();
    const lockKey = `imp:lock:${userId}:${String(req.params.eventId || '')}`;
    try {
        if (!(await kv_1.kv.setNX(lockKey, '1', LOCK_MS))) {
            res.status(409).json({ success: false, code: 'UPLOAD_IN_PROGRESS', message: 'Your invitee list is still being uploaded. Please wait for it to finish.' });
            return;
        }
    }
    catch {
        return next(); // the store is out of reach: a guard must never block the upload
    }
    res.on('close', () => { void kv_1.kv.del(lockKey).catch(() => undefined); });
    next();
}
