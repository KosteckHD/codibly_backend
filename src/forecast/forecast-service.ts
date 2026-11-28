import { fetchGenerationMix } from './carbon-intensity.js';
import type { GenerationSlot } from './forecast.js';

const FRESH_MS = 5 * 60_000;
const MAX_AGE_MS = 30 * 60_000;
const RETRY_DELAY_MS = 15_000;

type Snapshot = { slots: ReadonlyMap<number, GenerationSlot>; fetchedAt: number };
type CacheEntry = {
  start: number;
  snapshot?: Snapshot;
  pending?: Promise<void>;
  retryAt: number;
};

export function createForecastService(load = fetchGenerationMix, now = Date.now) {
  let cache: CacheEntry | undefined;

  return async function getForecast(start: number, end: number) {
    if (cache?.start !== start) cache = { start, retryAt: 0 };
    const entry = cache;

    if (entry.snapshot && now() - entry.snapshot.fetchedAt < FRESH_MS) {
      return { ...entry.snapshot, freshness: 'fresh' as const };
    }

    if (!entry.pending && now() >= entry.retryAt) {
      entry.pending = (async () => {
        try {
          const slots = await load(start, end);
          if (slots.size === 0) throw new Error('No valid generation intervals');
          entry.snapshot = { slots, fetchedAt: now() };
        } catch {
          entry.retryAt = now() + RETRY_DELAY_MS;
        }
      })();
      void entry.pending.finally(() => { entry.pending = undefined; });
    }

    await entry.pending;
    const snapshot = entry.snapshot;
    if (!snapshot || now() - snapshot.fetchedAt >= MAX_AGE_MS) return null;

    return {
      ...snapshot,
      freshness: now() - snapshot.fetchedAt < FRESH_MS ? 'fresh' as const : 'stale' as const,
    };
  };
}
