"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.floodGuard = floodGuard;
const express_rate_limit_1 = require("express-rate-limit");
const securityLog_1 = require("../utils/securityLog");
/**
 * The first thing every request meets. It keeps one source from using up the server for everybody else, before any database work is done:
 *  - at most `IN_FLIGHT_PER_NETWORK` requests of one network are worked on at a time (three hundred staff scanning at the same instant fit);
 *  - at most `IN_FLIGHT` in all: beyond that the server answers "busy, try again" at once instead of slowing down until nothing works;
 *  - a network whose requests keep being refused (guessing addresses, passes or tokens) is turned away for the rest of the minute, as is one
 *    asking far more than a full venue could.
 * The counts live in this server's memory: no request waits for them, and they work while the database or the shared store is away.
 */
const setting = (name, fallback) => { const n = Number(process.env[name]); return Number.isFinite(n) && n > 0 ? n : fallback; };
const limits = () => ({
    inFlight: setting('FLOOD_IN_FLIGHT', 1500),
    inFlightPerNetwork: setting('FLOOD_IN_FLIGHT_PER_NETWORK', 600),
    perMinute: setting('FLOOD_PER_MINUTE', 12_000),
    refusedPerMinute: setting('FLOOD_REFUSED_PER_MINUTE', 1500),
});
const WINDOW_MS = 60_000;
const MOST_NETWORKS = 50_000;
const networks = new Map();
let busy = 0;
const skip = () => process.env.NODE_ENV === 'test' && process.env.ENABLE_RATE_LIMIT_TESTS !== 'true';
// a request that was wrong in itself; a conflict (409: already checked in) or a limit (429) is ordinary use
const REFUSALS = new Set([400, 401, 403, 404, 405, 413, 415]);
function forgetOld(now) {
    for (const [key, n] of networks)
        if (!n.busy && now - n.from >= WINDOW_MS)
            networks.delete(key);
    // (an attacker with endless addresses cannot fill the memory either: the oldest idle ones go first)
    if (networks.size > MOST_NETWORKS)
        for (const [key, n] of networks) {
            if (!n.busy)
                networks.delete(key);
            if (networks.size <= MOST_NETWORKS / 2)
                break;
        }
}
const sweeper = setInterval(() => forgetOld(Date.now()), WINDOW_MS);
sweeper.unref();
function floodGuard(req, res, next) {
    if (skip() || req.path === '/api/health')
        return next();
    const now = Date.now();
    const max = limits();
    const key = (0, express_rate_limit_1.ipKeyGenerator)(req.ip || '');
    let n = networks.get(key);
    if (!n) {
        if (networks.size >= MOST_NETWORKS)
            forgetOld(now);
        networks.set(key, (n = { busy: 0, asked: 0, refused: 0, from: now, reported: false }));
    }
    else if (now - n.from >= WINDOW_MS)
        Object.assign(n, { asked: 0, refused: 0, from: now, reported: false });
    n.asked++;
    const turnAway = (status, seconds, message, code) => {
        if (!n.reported) {
            n.reported = true;
            (0, securityLog_1.securityEvent)('RATE_LIMITED', req, { limiter: 'floodGuard' });
        } // once a minute: the log is not flooded either
        res.setHeader('Retry-After', String(seconds));
        res.status(status).json({ success: false, code, message });
    };
    if (n.asked > max.perMinute || n.refused >= max.refusedPerMinute)
        return turnAway(429, Math.ceil((n.from + WINDOW_MS - now) / 1000), 'Too many requests from this network. Please try again in a minute.', 'RATE_LIMITED');
    if (n.busy >= max.inFlightPerNetwork)
        return turnAway(429, 2, 'Too many requests at once. Please try again in a moment.', 'RATE_LIMITED');
    if (busy >= max.inFlight)
        return turnAway(503, 2, 'The service is very busy right now. Please try again in a moment.', 'SERVICE_BUSY');
    const network = n;
    busy++;
    network.busy++;
    let done = false;
    // 'close' comes after every answer, and also when the other side hangs up before it
    res.on('close', () => {
        if (done)
            return;
        done = true;
        busy--;
        network.busy--;
        if (REFUSALS.has(res.statusCode))
            network.refused++;
    });
    next();
}
