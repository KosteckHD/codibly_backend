import assert from 'node:assert/strict';
import test from 'node:test';
import pg from 'pg';
import { createApp } from '../src/app.js';
import { createForecastService } from '../src/forecast/forecast-service.js';
import { startTestServer } from './http-test-server.js';

test('invalid duration is rejected before contacting the forecast service', async (t) => {
  const pool = new pg.Pool();
  let forecastCalls = 0;
  const app = createApp({ pool, webOrigin: 'http://localhost:5173', getForecast: createForecastService(async () => {
    forecastCalls += 1;
    return new Map();
  }) });
  const server = await startTestServer(app);
  t.after(async () => { await server.close(); await pool.end(); });

  for (const query of ['', '?durationHours=0', '?durationHours=7', '?durationHours=1.5', '?durationHours=1&durationHours=2']) {
    const result = await fetch(`${server.url}/api/charging-window${query}`);
    assert.equal(result.status, 400);
    assert.equal((await result.json()).error.code, 'INVALID_INPUT');
  }
  assert.equal(forecastCalls, 0);
  const result = await fetch(`${server.url}/api/charging-window?durationHours=6`);
  assert.equal(result.status, 503);
  assert.equal((await result.json()).error.code, 'FORECAST_UNAVAILABLE');
  assert.equal(forecastCalls, 1);
});

test('there is a single allowed CORS origin and session creation requires a booking header', async (t) => {
  const pool = new pg.Pool();
  const webOrigin = 'https://planner.example';
  const server = await startTestServer(createApp({ pool, webOrigin, secureCookies: true }));
  t.after(async () => { await server.close(); await pool.end(); });

  const health = await fetch(`${server.url}/api/health`, { headers: { Origin: webOrigin } });
  assert.equal(health.headers.get('access-control-allow-origin'), webOrigin);
  assert.equal(health.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(health.headers.get('x-powered-by'), null);

  const unapproved = await fetch(`${server.url}/api/session`, {
    method: 'POST', headers: { Origin: 'https://other.example', 'X-Booking-Request': '1' },
  });
  assert.equal(unapproved.status, 403);
  assert.equal(unapproved.headers.get('access-control-allow-origin'), null);

  const noHeader = await fetch(`${server.url}/api/session`, { method: 'POST', headers: { Origin: webOrigin } });
  assert.equal(noHeader.status, 403);

  const approved = await fetch(`${server.url}/api/session`, {
    method: 'POST', headers: { Origin: webOrigin, 'X-Booking-Request': '1' },
  });
  assert.equal(approved.status, 204);
  const cookie = approved.headers.get('set-cookie') ?? '';
  assert.match(cookie, /^__Host-codibly-session=[\w-]{43};/);
  for (const attribute of ['Path=/', 'HttpOnly', 'Secure', 'SameSite=Strict']) assert.ok(cookie.includes(attribute));
  const alreadySignedIn = await fetch(`${server.url}/api/session`, {
    method: 'POST', headers: { Origin: webOrigin, 'X-Booking-Request': '1', Cookie: cookie.split(';')[0]! },
  });
  assert.equal(alreadySignedIn.status, 204);
  assert.equal(alreadySignedIn.headers.get('set-cookie'), null);
});
