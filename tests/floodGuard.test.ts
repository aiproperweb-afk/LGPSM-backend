// Somebody trying to bring the server down is turned away cheaply, and everybody else carries on.
import express from 'express';
import request from 'supertest';
import { floodGuard } from '../src/middlewares/floodGuard';
import { callProvider, ProviderBusy } from '../src/utils/providerCalls';

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const server = () => {
  const app = express();
  app.set('trust proxy', 1);
  app.use(floodGuard);
  app.get('/slow', async (_q, r) => { await wait(150); r.json({}); });
  app.get('/wrong', (_q, r) => { r.status(404).json({}); });
  app.get('/taken', (_q, r) => { r.status(409).json({}); });
  app.get(['/ok', '/api/health'], (_q, r) => { r.json({}); });
  return app;
};
const from = (app: any, ip: string, path: string) => request(app).get(path).set('X-Forwarded-For', ip).then((r) => r);
beforeAll(() => { process.env.ENABLE_RATE_LIMIT_TESTS = 'true'; });
afterAll(() => { delete process.env.ENABLE_RATE_LIMIT_TESTS; });
afterEach(() => { for (const k of Object.keys(process.env)) if (k.startsWith('FLOOD_')) delete process.env[k]; });

it('a network guessing addresses is stopped; ordinary conflicts do not count, and other networks are not affected', async () => {
  process.env.FLOOD_REFUSED_PER_MINUTE = '5';
  const app = server();
  for (let i = 0; i < 8; i++) expect((await from(app, '1.1.1.1', '/taken')).status).toBe(409);
  for (let i = 0; i < 5; i++) expect((await from(app, '1.1.1.1', '/wrong')).status).toBe(404);
  const stopped = await from(app, '1.1.1.1', '/ok');
  expect(stopped.status).toBe(429);
  expect(Number(stopped.headers['retry-after'])).toBeGreaterThan(0);
  expect((await from(app, '2.2.2.2', '/ok')).status).toBe(200);
});

it('a flood of requests at once is capped per network and in all, and room comes back when they end', async () => {
  process.env.FLOOD_IN_FLIGHT_PER_NETWORK = '4';
  process.env.FLOOD_IN_FLIGHT = '6';
  const app = server();
  const listening = app.listen(0);
  const flood = await Promise.all([...Array.from({ length: 10 }, () => from(listening, '3.3.3.3', '/slow')), wait(60).then(() => from(listening, '4.4.4.4', '/slow'))]);
  expect(flood.slice(0, 10).filter((r) => r.status === 200)).toHaveLength(4);
  expect(flood[10].status).toBe(200);
  const crowd = await Promise.all(Array.from({ length: 9 }, (_, i) => from(listening, `5.5.5.${i}`, '/slow')));
  expect(crowd.filter((r) => r.status === 503 && r.body.code === 'SERVICE_BUSY')).toHaveLength(3);
  expect((await from(listening, '3.3.3.3', '/ok')).status).toBe(200);
  await new Promise((r) => listening.close(r));
});

it('the health check always answers', async () => {
  process.env.FLOOD_PER_MINUTE = '1';
  const app = server();
  await from(app, '6.6.6.6', '/ok');
  expect((await from(app, '6.6.6.6', '/ok')).status).toBe(429);
  expect((await from(app, '6.6.6.6', '/api/health')).status).toBe(200);
});

describe('a mail service that asks to slow down', () => {
  it('is obeyed by the whole send, and every message still goes', async () => {
    let calls = 0;
    const call = async () => { calls++; if (calls <= 3) throw new ProviderBusy('slow down', 200); return 'ok'; };
    const began = Date.now();
    expect(await Promise.all(Array.from({ length: 6 }, () => callProvider('t1', call, true)))).toEqual(Array(6).fill('ok'));
    expect(calls).toBe(9);
    expect(Date.now() - began).toBeGreaterThanOrEqual(190);
  });
  it('any other failure may have been delivered, so it is never repeated', async () => {
    let calls = 0;
    await expect(callProvider('t2', async () => { calls++; throw new Error('timeout'); }, true)).rejects.toThrow('timeout');
    expect(calls).toBe(1);
  });
});
