import express from 'express';
import request from 'supertest';
import { friendlyErrors } from '../src/middlewares/friendlyErrors';
import { friendlyError } from '../src/utils/friendlyError';

const app = express();
app.use(friendlyErrors);
app.get('/db', (_req, res) => { res.status(400).json({ success: false, message: 'connect ECONNREFUSED 127.0.0.1:27017' }); });
app.get('/bare', (_req, res) => { res.status(500).json({ error: 'Internal Server Error' }); });
app.get('/rule', (_req, res) => { res.status(409).json({ success: false, code: 'ALREADY_USED', message: 'This pass has already been used' }); });
app.get('/ok', (_req, res) => { res.json({ message: 'MongoDB connected' }); });

describe('no technical wording leaves the server', () => {
  beforeAll(() => jest.spyOn(console, 'warn').mockImplementation(() => undefined));

  it('replaces technical failures, keeps the status, and keeps sentences written for people', async () => {
    const db = await request(app).get('/db');
    expect([db.status, db.body.message]).toEqual([400, 'Please check the details you entered and try again.']);
    expect((await request(app).get('/bare')).body.error).toBe('Something went wrong on our side. Please try again in a moment.');
    expect((await request(app).get('/rule')).body).toEqual({ success: false, code: 'ALREADY_USED', message: 'This pass has already been used' });
    expect((await request(app).get('/ok')).body.message).toBe('MongoDB connected'); // only refusals and failures
  });

  it('keeps names that merely look technical', () => {
    for (const said of ['A session named "Certificate Ceremony" already exists', 'Stack Summit overlaps another session', 'Invalid email or password', 'The email could not be delivered'])
      expect(friendlyError(said, 400)).toBe(said);
  });
});
