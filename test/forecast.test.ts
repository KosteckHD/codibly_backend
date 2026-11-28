import assert from 'node:assert/strict';
import test from 'node:test';
import { Temporal } from '@js-temporal/polyfill';
import { fetchGenerationMix } from '../src/forecast/carbon-intensity.js';
import { createForecastService } from '../src/forecast/forecast-service.js';
import { findChargingWindow, summarizeDay } from '../src/forecast/forecast.js';
import type { GenerationSlot } from '../src/forecast/forecast.js';
import { forecastHorizon, isoInstant, SLOT_MS } from '../src/time.js';

function slot(cleanShare: number): GenerationSlot {
  return { cleanShare, fuelShares: new Map([['wind', cleanShare], ['gas', 100 - cleanShare]]) };
}

test('London day boundaries account for both daylight saving transitions', () => {
  const spring = forecastHorizon(Temporal.Instant.from('2026-03-29T12:00Z'));
  const autumn = forecastHorizon(Temporal.Instant.from('2026-10-25T12:00Z'));
  assert.equal(summarizeDay(new Map(), spring.days[0]!).cleanTimeline.shares.length, 46);
  const autumnDay = autumn.days[0]!;
  const repeated = summarizeDay(new Map([
    [Date.parse('2026-10-25T00:00Z'), slot(40)], [Date.parse('2026-10-25T01:00Z'), slot(65)],
  ]), autumnDay);
  assert.equal(repeated.cleanTimeline.startsAt, '2026-10-24T23:00:00Z');
  assert.equal(repeated.cleanTimeline.shares.length, 50);
  assert.deepEqual(repeated.cleanTimeline.shares.slice(0, 5), [null, null, 40, null, 65]);
  assert.equal(spring.chargingStart, Date.parse('2026-03-29T23:00Z'));
  assert.equal(autumn.chargingStart, Date.parse('2026-10-26T00:00Z'));
  assert.equal(forecastHorizon(Temporal.Instant.from('2026-07-04T23:30Z')).days[0]!.date, '2026-07-05');
});

test('daily mix averages available slots, exposing the difference between zero and missing data', () => {
  const start = Date.parse('2026-01-01T00:00:00Z');
  const day = { date: '2026-01-01', start, end: start + 3 * SLOT_MS };
  assert.deepEqual(summarizeDay(new Map([[start, slot(0)], [start + 2 * SLOT_MS, slot(60)]]), day), {
    date: '2026-01-01', expectedSlots: 3, availableSlots: 2, cleanShare: 30,
    cleanTimeline: { startsAt: '2026-01-01T00:00:00Z', shares: [0, null, 60] },
    mix: [{ fuel: 'gas', share: 70 }, { fuel: 'wind', share: 30 }],
  });
  assert.deepEqual(summarizeDay(new Map(), day), {
    date: '2026-01-01', expectedSlots: 3, availableSlots: 0, cleanShare: null, mix: [],
    cleanTimeline: { startsAt: '2026-01-01T00:00:00Z', shares: [null, null, null] },
  });
});

test('a three-hour window uses six intervals and can cross midnight', () => {
  const from = Date.parse('2026-12-01T21:30Z');
  const slots = new Map([25, 70, 80, 90, 60, 80, 70, 5].map((share, index) => [
    from + index * SLOT_MS, slot(share),
  ]));
  assert.deepEqual(findChargingWindow(slots, from, from + 8 * SLOT_MS, 3).window, {
    startsAt: '2026-12-01T22:00:00Z', endsAt: '2026-12-02T01:00:00Z', cleanShare: 75,
  });
});

test('a window cannot cross missing data and equal windows keep the earlier start', () => {
  const gaps = new Map([[0, slot(100)], [2 * SLOT_MS, slot(100)]]);
  assert.equal(findChargingWindow(gaps, 0, 3 * SLOT_MS, 1).window, null);
  const ties = new Map([[0, slot(65.3)], [SLOT_MS, slot(65.3)], [2 * SLOT_MS, slot(65.3)]]);
  assert.deepEqual(findChargingWindow(ties, 0, 3 * SLOT_MS, 1).window, {
    startsAt: '1970-01-01T00:00:00Z', endsAt: '1970-01-01T01:00:00Z', cleanShare: 65.3,
  });
});

test('Carbon Intensity response is filtered to valid intervals and clean share sums all five fuels', async () => {
  const from = Date.parse('2026-01-01T00:00Z');
  const generationmix = ['biomass', 'nuclear', 'hydro', 'wind', 'solar', 'gas']
    .map((fuel, i) => ({ fuel, perc: i === 5 ? 65 : 5 + i }));
  const fetcher: typeof fetch = async (input, options) => {
    assert.equal(String(input), 'https://api.carbonintensity.org.uk/generation/2026-01-01T00:00Z/2026-01-01T03:00Z');
    assert.ok(options?.signal instanceof AbortSignal);
    return Response.json({ data: [
      { from: '2025-12-31T23:30Z', to: '2026-01-01T00:00Z', generationmix },
      { from: '2026-01-01T00:00Z', to: '2026-01-01T00:30Z', generationmix },
      { from: '2026-01-01T00:30Z', to: '2026-01-01T01:30Z', generationmix },
      { from: '2026-01-01T00:45Z', to: '2026-01-01T01:15Z', generationmix },
      { from: '2026-01-01T01:30Z', to: '2026-01-01T02:00Z', generationmix: generationmix.slice(1) },
      { from: '2026-01-01T02:00Z', to: '2026-01-01T02:30Z', generationmix: [...generationmix, generationmix[0]] },
      { from: '2026-01-01T03:00Z', to: '2026-01-01T03:30Z', generationmix },
      { from: '2026-01-01T02:30Z', to: '2026-01-01T03:00Z', generationmix: [{ fuel: 'gas', perc: '65' }] },
    ] });
  };

  const slots = await fetchGenerationMix(from, from + 6 * SLOT_MS, fetcher);
  assert.deepEqual([...slots.keys()], [from]);
  assert.equal(slots.get(from)?.cleanShare, 35);
});

test('rounded mixes stay usable and inconsistent totals become missing intervals', async () => {
  const start = Date.parse('2026-01-01T00:00Z');
  const totals = [99.8, 100.2, 150, 88];
  const end = start + totals.length * SLOT_MS;
  const fetcher: typeof fetch = async () => Response.json({
    data: totals.map((total, index) => ({
      from: isoInstant(start + index * SLOT_MS),
      to: isoInstant(start + (index + 1) * SLOT_MS),
      generationmix: ['biomass', 'nuclear', 'hydro', 'wind', 'solar']
        .map((fuel) => ({ fuel, perc: fuel === 'solar' ? total - 80 : 20 })),
    })),
  });

  const slots = await fetchGenerationMix(start, end, fetcher);
  const day = summarizeDay(slots, { date: '2026-01-01', start, end });
  assert.equal(day.availableSlots, 2);
  assert.deepEqual(day.cleanTimeline.shares, [99.8, 100, null, null]);
});

test('forecast cache shares requests and expires stale data after an upstream failure', async () => {
  let calls = 0;
  let time = 0;
  let fail = false;
  const getForecast = createForecastService(async () => {
    calls += 1;
    if (fail) throw new Error('upstream unavailable');
    return new Map([[0, slot(50)]]);
  }, () => time);

  const [first, second] = await Promise.all([getForecast(0, SLOT_MS), getForecast(0, SLOT_MS)]);
  assert.equal(calls, 1);
  assert.equal(first?.freshness, 'fresh');
  assert.deepEqual(first, second);

  time = 5 * 60_000;
  fail = true;
  assert.equal((await getForecast(0, SLOT_MS))?.freshness, 'stale');
  assert.equal((await getForecast(0, SLOT_MS))?.freshness, 'stale');
  assert.equal(calls, 2);
  assert.equal(await getForecast(SLOT_MS, 2 * SLOT_MS), null);
  time = 30 * 60_000;
  assert.equal(await getForecast(0, SLOT_MS), null);
});

test('a snapshot expires 30 minutes after it was fetched even if the horizon stays the same', async () => {
  let time = 0;
  const getForecast = createForecastService(async () => time === 0 ? new Map([[0, slot(50)]]) : new Map(), () => time);
  assert.equal((await getForecast(0, SLOT_MS))?.freshness, 'fresh');
  time += 30 * 60_000 - 1;
  assert.equal((await getForecast(0, SLOT_MS))?.freshness, 'stale');
  time += 1;
  assert.equal(await getForecast(0, SLOT_MS), null);
});
