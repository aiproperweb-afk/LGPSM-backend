import { RequestHandler } from 'express';
import { friendlyError } from '../utils/friendlyError';

/** The last guard on every refusal and failure: nothing technical leaves the server. The original wording goes to the server log. */
export const friendlyErrors: RequestHandler = (req, res, next) => {
  const json = res.json.bind(res);
  res.json = (body: any) => {
    if (res.statusCode >= 400 && body && typeof body === 'object' && !Array.isArray(body)) {
      const key = typeof body.message === 'string' ? 'message' : typeof body.error === 'string' ? 'error' : null;
      if (key) {
        const safe = friendlyError(body[key], res.statusCode);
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
