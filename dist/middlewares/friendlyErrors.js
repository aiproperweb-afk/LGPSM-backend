"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.friendlyErrors = void 0;
const friendlyError_1 = require("../utils/friendlyError");
/** The last guard on every refusal and failure: nothing technical leaves the server. The original wording goes to the server log. */
const friendlyErrors = (req, res, next) => {
    const json = res.json.bind(res);
    res.json = (body) => {
        if (res.statusCode >= 400 && body && typeof body === 'object' && !Array.isArray(body)) {
            const key = typeof body.message === 'string' ? 'message' : typeof body.error === 'string' ? 'error' : null;
            if (key) {
                const safe = (0, friendlyError_1.friendlyError)(body[key], res.statusCode);
                if (safe !== body[key]) {
                    console.warn(`[error] ${req.method} ${req.baseUrl}${req.route?.path || ''} ${res.statusCode}: ${body[key]}`);
                    body = { ...body, [key]: safe };
                }
            }
        }
        return json(body);
    };
    next();
};
exports.friendlyErrors = friendlyErrors;
