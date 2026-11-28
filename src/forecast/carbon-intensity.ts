import { Temporal } from '@js-temporal/polyfill';
import { z } from 'zod';
import { SLOT_MS } from '../time.js';
import { cleanFuels } from './forecast.js';
import type { GenerationSlot } from './forecast.js';

// The provider rounds each fuel share to one decimal place.
const MIX_ROUNDING_TOLERANCE = 0.5;

const feed = z.object({ data: z.array(z.unknown()) });
const utcDateTime = z.union([z.iso.datetime({ precision: -1 }), z.iso.datetime()]);
const interval = z.object({
  from: utcDateTime,
  to: utcDateTime,
  generationmix: z.array(z.object({
    fuel: z.string().min(1),
    perc: z.number().min(0).max(100),
  })).min(1),
});

export async function fetchGenerationMix(start: number, end: number, fetcher = fetch) {
  const format = (timestamp: number) => Temporal.Instant.fromEpochMilliseconds(timestamp)
    .toString({ smallestUnit: 'minute' });
  const response = await fetcher(`https://api.carbonintensity.org.uk/generation/${format(start)}/${format(end)}`, {
    headers: { Accept: 'application/json' },
    redirect: 'error',
    signal: AbortSignal.timeout(4_000),
  });

  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`Carbon Intensity API returned HTTP ${response.status}`);
  }

  const { data } = feed.parse(await response.json());
  const slots = new Map<number, GenerationSlot>();

  for (const row of data) {
    const result = interval.safeParse(row);
    if (!result.success) continue;

    const { from, to, generationmix } = result.data;
    const startsAt = Temporal.Instant.from(from);
    const time = startsAt.epochMilliseconds;
    if (time < start || time >= end || time % SLOT_MS !== 0 ||
        startsAt.epochNanoseconds % 1_000_000n !== 0n ||
        !startsAt.add({ minutes: 30 }).equals(Temporal.Instant.from(to))) continue;

    const shares = new Map(generationmix.map(({ fuel, perc }) => [fuel, perc]));
    const cleanShares = [...cleanFuels].map((fuel) => shares.get(fuel));
    if (shares.size !== generationmix.length || cleanShares.some((share) => share === undefined)) continue;

    const mixTotal = generationmix.reduce((total, { perc }) => total + perc, 0);
    if (Math.abs(mixTotal - 100) > MIX_ROUNDING_TOLERANCE) continue;

    const cleanTotal = cleanShares.reduce<number>((total, share) => total + (share ?? 0), 0);
    slots.set(time, {
      fuelShares: shares,
      cleanShare: Math.min(100, cleanTotal),
    });
  }

  return slots;
}
