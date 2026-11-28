import cors from 'cors';
import express from 'express';
import helmet from 'helmet';
import type { Pool } from 'pg';
import { createForecastRouter } from './forecast/forecast-routes.js';
import { createForecastService } from './forecast/forecast-service.js';
import { handleError, HttpError } from './http-error.js';
import { createReservationRepository } from './reservations/reservation-repository.js';
import { createReservationRouter } from './reservations/reservation-routes.js';

export function createApp({
  pool,
  webOrigin,
  secureCookies = false,
  getForecast = createForecastService(),
}: {
  pool: Pool;
  webOrigin: string;
  secureCookies?: boolean;
  getForecast?: ReturnType<typeof createForecastService>;
}) {
  const app = express();
  app.disable('x-powered-by');
  app.set('query parser', 'simple');
  app.use(helmet({ strictTransportSecurity: secureCookies ? undefined : false }));
  app.use('/api', cors({
    origin: (origin, callback) => callback(null, origin === webOrigin),
    credentials: true,
    methods: ['GET', 'POST', 'DELETE'],
    allowedHeaders: ['Content-Type', 'X-Booking-Request'],
    maxAge: 600,
  }));
  app.use('/api', (_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });
  app.get('/api/health', (_req, res) => { res.json({ status: 'ok' }); });
  app.use('/api', createForecastRouter(getForecast));
  app.use('/api', createReservationRouter(createReservationRepository(pool), { webOrigin, secureCookies }));
  app.use((_req, _res, next) => next(new HttpError(404, 'NOT_FOUND', 'Endpoint not found.')));
  app.use(handleError);
  return app;
}
