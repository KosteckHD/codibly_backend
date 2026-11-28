import { Temporal } from '@js-temporal/polyfill';

export const TIME_ZONE = 'Europe/London';
export const SLOT_MS = 30 * 60_000;

function describeDay(date: Temporal.PlainDate) {
  return {
    date: date.toString(),
    start: date.toZonedDateTime(TIME_ZONE).epochMilliseconds,
    end: date.add({ days: 1 }).toZonedDateTime(TIME_ZONE).epochMilliseconds,
  };
}

export function forecastHorizon(now: Temporal.Instant) {
  const today = now.toZonedDateTimeISO(TIME_ZONE).toPlainDate();
  const first = describeDay(today);
  const second = describeDay(today.add({ days: 1 }));
  const third = describeDay(today.add({ days: 2 }));

  return { days: [first, second, third], start: first.start, end: third.end, chargingStart: second.start };
}

export function isoInstant(milliseconds: number) {
  return Temporal.Instant.fromEpochMilliseconds(milliseconds).toString();
}
