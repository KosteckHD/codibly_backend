import { SLOT_MS, isoInstant } from '../time.js';

export const cleanFuels = new Set(['biomass', 'nuclear', 'hydro', 'wind', 'solar']);

export type GenerationSlot = {
  fuelShares: ReadonlyMap<string, number>;
  cleanShare: number;
};

type Slots = ReadonlyMap<number, GenerationSlot>;

function roundPercentage(value: number) {
  return Math.round(value * 100) / 100;
}

export function summarizeDay(slots: Slots, day: { date: string; start: number; end: number }) {
  const totals = new Map<string, number>();
  const shares: (number | null)[] = [];
  let cleanTotal = 0;
  let availableSlots = 0;

  for (let start = day.start; start < day.end; start += SLOT_MS) {
    const slot = slots.get(start);
    shares.push(slot ? roundPercentage(slot.cleanShare) : null);
    if (!slot) continue;

    availableSlots += 1;
    cleanTotal += slot.cleanShare;
    for (const [fuel, share] of slot.fuelShares) {
      totals.set(fuel, (totals.get(fuel) ?? 0) + share);
    }
  }

  return {
    date: day.date,
    expectedSlots: shares.length,
    availableSlots,
    cleanShare: availableSlots > 0 ? roundPercentage(cleanTotal / availableSlots) : null,
    cleanTimeline: { startsAt: isoInstant(day.start), shares },
    mix: [...totals].sort(([a], [b]) => a.localeCompare(b, 'en')).map(([fuel, total]) => ({
      fuel,
      share: roundPercentage(total / availableSlots),
    })),
  };
}

export function findChargingWindow(slots: Slots, from: number, to: number, durationHours: number) {
  const windowSlots = durationHours * 2;
  let availableSlots = 0;
  let consecutiveSlots = 0;
  let sum = 0;
  let best: { start: number; sum: number } | undefined;

  for (let start = from; start < to; start += SLOT_MS) {
    const slot = slots.get(start);
    if (!slot) {
      consecutiveSlots = 0;
      sum = 0;
      continue;
    }

    availableSlots += 1;
    consecutiveSlots += 1;
    sum += slot.cleanShare;
    if (consecutiveSlots > windowSlots) {
      sum -= slots.get(start - windowSlots * SLOT_MS)!.cleanShare;
    }

    // Retain the earliest window when two sums differ only by floating-point noise.
    if (consecutiveSlots >= windowSlots && (!best || sum > best.sum + 1e-9)) {
      best = { start: start - (windowSlots - 1) * SLOT_MS, sum };
    }
  }

  return {
    expectedSlots: (to - from) / SLOT_MS,
    availableSlots,
    window: best ? {
      startsAt: isoInstant(best.start),
      endsAt: isoInstant(best.start + windowSlots * SLOT_MS),
      cleanShare: roundPercentage(best.sum / windowSlots),
    } : null,
  };
}
