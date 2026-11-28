import { Temporal } from '@js-temporal/polyfill';
import { Router } from 'express';
import { z } from 'zod';
import { chargingDuration } from '../charging-duration.js';
import { HttpError } from '../http-error.js';
import { forecastHorizon, isoInstant, TIME_ZONE } from '../time.js';
import type { createForecastService } from './forecast-service.js';
import { findChargingWindow, summarizeDay } from './forecast.js';

const chargingQuery = z.strictObject({
  durationHours: z.string().regex(/^\d+$/).transform(Number).pipe(chargingDuration),
});

export function createForecastRouter(
  getForecast: ReturnType<typeof createForecastService>,
  now = Temporal.Now.instant,
) {
  const router = Router();

  async function getHorizon() {
    const horizon = forecastHorizon(now());
    const snapshot = await getForecast(horizon.start, horizon.end);
    if (!snapshot) {
      throw new HttpError(503, 'FORECAST_UNAVAILABLE', 'Energy data is temporarily unavailable.');
    }

    return {
      horizon,
      slots: snapshot.slots,
      metadata: { timeZone: TIME_ZONE, freshness: snapshot.freshness, fetchedAt: isoInstant(snapshot.fetchedAt) },
    };
  }

  router.get('/energy-mix', async (_req, res) => {
    const { horizon, slots, metadata } = await getHorizon();
    res.json({ ...metadata, days: horizon.days.map((day) => summarizeDay(slots, day)) });
  });

  router.get('/charging-window', async (req, res) => {
    const { durationHours } = chargingQuery.parse(req.query);
    const { horizon, slots, metadata } = await getHorizon();
    res.json({
      ...metadata,
      durationHours,
      from: isoInstant(horizon.chargingStart),
      to: isoInstant(horizon.end),
      ...findChargingWindow(slots, horizon.chargingStart, horizon.end, durationHours),
    });
  });

  return router;
}
