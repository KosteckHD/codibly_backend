import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { createApp } from '../src/app.js';
import { migrate } from '../src/db/migrate.js';
import { createPool } from '../src/db/pool.js';
import { startTestServer } from './http-test-server.js';

const webOrigin = 'http://localhost:5173';
const dbUrl = process.env.TEST_DATABASE_URL;
assert.ok(dbUrl, 'Set TEST_DATABASE_URL to a dedicated integration database.');
assert.notEqual(dbUrl, process.env.DATABASE_URL, 'Use a dedicated integration database.');

const pool = createPool(dbUrl);
const fixtureChargers = [randomUUID(), randomUUID()] as const;
let server: Awaited<ReturnType<typeof startTestServer>>;
let owner: string;
let otherOwner: string;

const start = Math.ceil(Date.now() / 3_600_000) * 3_600_000 + 7 * 24 * 3_600_000;
function time(hours: number) {
  return new Date(start + hours * 3_600_000).toISOString();
}

function api(path: string, options: { method?: string; session?: string; body?: object } = {}) {
  return fetch(`${server.url}/api${path}`, {
    method: options.method,
    headers: {
      Origin: webOrigin,
      'X-Booking-Request': '1',
      ...(options.session ? { Cookie: options.session } : {}),
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
}

async function openSession() {
  const response = await api('/session', { method: 'POST' });
  assert.equal(response.status, 204);
  const cookie = response.headers.get('set-cookie')?.split(';')[0];
  assert.ok(cookie);
  return cookie;
}

function book(chargerId: string, startsAt: string, durationHours: number, session = owner) {
  return api('/reservations', { method: 'POST', session, body: { chargerId, startsAt, durationHours } });
}

before(async () => {
  await Promise.all([migrate(pool), migrate(pool)]);
  await pool.query(`
    INSERT INTO chargers (id, name, location) VALUES ($1, 'Integration charger A', 'Test'), ($2, 'Integration charger B', 'Test')
  `, fixtureChargers.slice());
  server = await startTestServer(createApp({ pool, webOrigin }));
  [owner, otherOwner] = await Promise.all([openSession(), openSession()]);
});

after(async () => {
  try {
    await server?.close();
    await pool.query('DELETE FROM reservations WHERE charger_id = ANY($1::uuid[])', [fixtureChargers]);
    await pool.query('DELETE FROM chargers WHERE id = ANY($1::uuid[])', [fixtureChargers]);
  } finally {
    await pool.end();
  }
});

test('migration seeds three example chargers and the API lists them', async () => {
  const response = await api('/chargers');
  assert.equal(response.status, 200);
  const { chargers } = await response.json();
  const examples = chargers.filter(({ location }: { location: string }) => location !== 'Test');
  assert.deepEqual(examples.map(({ name }: { name: string }) => name), [
    'Piccadilly 01', 'Southbank 01', 'Temple Meads 01',
  ]);
});

test('invalid bookings fail with targeted HTTP errors', async () => {
  const past = await book(fixtureChargers[0], '2000-01-01T00:00:00Z', 1);
  assert.equal(past.status, 422);
  assert.equal((await past.json()).error.code, 'START_IN_PAST');
  const missing = await book(randomUUID(), time(8), 1);
  assert.equal(missing.status, 404);
  assert.equal((await missing.json()).error.code, 'CHARGER_NOT_FOUND');
  const invalidDuration = await book(fixtureChargers[0], time(8), 1.5);
  assert.equal(invalidDuration.status, 400);
  const noOffset = await book(fixtureChargers[0], time(8).replace(/Z$/, ''), 1);
  assert.equal(noOffset.status, 400);
  const noSession = await book(fixtureChargers[0], time(8), 1, '');
  assert.equal(noSession.status, 401);
});

test('booking allows adjacent intervals and simultaneous use of different chargers', async () => {
  const [first, other] = await Promise.all([
    book(fixtureChargers[0], time(10), 2),
    book(fixtureChargers[1], time(10), 2, otherOwner),
  ]);
  assert.equal(first.status, 201);
  assert.equal(other.status, 201);
  const { reservation } = await first.json();
  assert.equal(reservation.endsAt, time(12));
  const offsetStart = time(13).replace(/Z$/, '+01:00');
  const adjacent = await book(fixtureChargers[0], offsetStart, 1);
  assert.equal(adjacent.status, 201);
  assert.equal((await adjacent.json()).reservation.startsAt, time(12));
});

test('concurrent overlapping requests yield one booking per charger and conflict errors', async () => {
  const results = await Promise.all(Array.from({ length: 10 }, (_, i) =>
    book(fixtureChargers[0], time(20), 6, i % 2 ? owner : otherOwner),
  ));
  const statuses = results.map(({ status }) => status).sort();
  assert.deepEqual(statuses, [201, ...Array<number>(9).fill(409)]);
  for (const response of results) {
    if (response.status === 409) assert.equal((await response.json()).error.code, 'CHARGER_OCCUPIED');
  }
});

test('calendar exposes occupancy and only the owner can list or cancel a reservation', async () => {
  const booked = await book(fixtureChargers[0], time(30), 2);
  assert.equal(booked.status, 201);
  const { reservation } = await booked.json();
  const calendarPath = `/chargers/${fixtureChargers[0]}/occupancy?${new URLSearchParams({ from: time(31), to: time(33) })}`;
  const calendar = await api(calendarPath);
  assert.deepEqual((await calendar.json()).intervals, [{ startsAt: time(30), endsAt: time(32) }]);
  assert.deepEqual((await (await api('/reservations')).json()).reservations, []);
  const hasBooking = (rows: Array<{ id: string }>) => rows.some(({ id }) => id === reservation.id);
  assert.equal(hasBooking((await (await api('/reservations', { session: otherOwner })).json()).reservations), false);
  assert.equal(hasBooking((await (await api('/reservations', { session: owner })).json()).reservations), true);

  const cancelPath = `/reservations/${reservation.id}`;
  assert.equal((await api(cancelPath, { method: 'DELETE', session: otherOwner })).status, 404);
  assert.equal((await api(cancelPath, { method: 'DELETE', session: owner })).status, 204);
  assert.equal((await api(cancelPath, { method: 'DELETE', session: owner })).status, 204);
  const canceled = await pool.query<{ canceled_at: Date }>('SELECT canceled_at FROM reservations WHERE id = $1', [reservation.id]);
  assert.ok(canceled.rows[0]?.canceled_at instanceof Date);
  assert.deepEqual((await (await api(calendarPath)).json()).intervals, []);
  assert.equal((await book(fixtureChargers[0], time(30), 2, otherOwner)).status, 201);
});

test('calendar respects half-open boundaries and validates the requested range', async () => {
  const charger = fixtureChargers[1];
  assert.equal((await book(charger, time(40), 2)).status, 201);
  const calendar = (from: string, to: string) =>
    api('/chargers/' + charger + '/occupancy?' + new URLSearchParams({ from, to }));

  const before = await calendar(time(39), time(40));
  const after = await calendar(time(42), time(43));
  assert.equal(before.status, 200);
  assert.equal(after.status, 200);
  assert.deepEqual((await before.json()).intervals, []);
  assert.deepEqual((await after.json()).intervals, []);
  assert.equal((await calendar(time(42), time(42))).status, 400);
  assert.equal((await calendar(time(40), time(40 + 32 * 24 + 1))).status, 400);
});
