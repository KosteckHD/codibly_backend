import { createHash, randomBytes } from 'node:crypto';
import { Temporal } from '@js-temporal/polyfill';
import { parse as parseCookies } from 'cookie';
import { json, Router } from 'express';
import type { Request, RequestHandler } from 'express';
import { z } from 'zod';
import { chargingDuration } from '../charging-duration.js';
import { HttpError } from '../http-error.js';
import type { createReservationRepository } from './reservation-repository.js';

const instant = z.union([z.iso.datetime({ offset: true, precision: -1 }), z.iso.datetime({ offset: true })]).transform((value) =>
  Temporal.Instant.from(value).toString({ smallestUnit: 'millisecond' }),
);
const chargerParams = z.object({ chargerId: z.uuid() });
const reservationParams = z.object({ id: z.uuid() });
const calendarQuery = z.strictObject({ from: instant, to: instant }).refine(({ from, to }) => {
  const start = Temporal.Instant.from(from);
  const end = Temporal.Instant.from(to);
  return Temporal.Instant.compare(start, end) < 0 &&
    Temporal.Instant.compare(end, start.add({ hours: 32 * 24 })) <= 0;
}, { path: ['to'], message: 'Use an increasing date range of at most 32 days.' });
const bookingBody = z.strictObject({ chargerId: z.uuid(), startsAt: instant, durationHours: chargingDuration });

const bookingErrors = {
  past: { status: 422, code: 'START_IN_PAST', message: 'The reservation must start in the future.' },
  occupied: { status: 409, code: 'CHARGER_OCCUPIED', message: 'This charger is already booked for that time.' },
  missing_charger: { status: 404, code: 'CHARGER_NOT_FOUND', message: 'Charger not found.' },
};

const SESSION_MAX_AGE_MS = 365 * 24 * 60 * 60_000;

export function createReservationRouter(
  repository: ReturnType<typeof createReservationRepository>,
  { webOrigin, secureCookies }: { webOrigin: string; secureCookies: boolean },
) {
  const router = Router();
  const cookieName = secureCookies ? '__Host-codibly-session' : 'codibly-session';

  function ownerKey(req: Request) {
    const token = parseCookies(req.headers.cookie ?? '')[cookieName];
    return token && /^[A-Za-z0-9_-]{43}$/.test(token) ?
      createHash('sha256').update(token).digest() : null;
  }

  function requireOwner(req: Request) {
    const owner = ownerKey(req);
    if (!owner) throw new HttpError(401, 'SESSION_REQUIRED', 'Start a booking session first.');
    return owner;
  }

  const requireBookingRequest: RequestHandler = (req, _res, next) => {
    if (req.get('origin') !== webOrigin || req.get('x-booking-request') !== '1') {
      throw new HttpError(403, 'ORIGIN_DENIED', 'Use the booking form to make this request.');
    }
    next();
  };

  router.post('/session', requireBookingRequest, (req, res) => {
    if (!ownerKey(req)) {
      res.cookie(cookieName, randomBytes(32).toString('base64url'), {
        httpOnly: true,
        secure: secureCookies,
        sameSite: 'strict',
        path: '/',
        maxAge: SESSION_MAX_AGE_MS,
      });
    }
    res.sendStatus(204);
  });

  router.get('/chargers', async (_req, res) => {
    res.json({ chargers: await repository.listChargers() });
  });

  router.get('/chargers/:chargerId/occupancy', async (req, res) => {
    const { chargerId } = chargerParams.parse(req.params);
    const { from, to } = calendarQuery.parse(req.query);
    const intervals = await repository.listOccupancy(chargerId, from, to);
    if (intervals === null) throw new HttpError(404, 'CHARGER_NOT_FOUND', 'Charger not found.');
    res.json({ chargerId, intervals });
  });

  router.get('/reservations', async (req, res) => {
    const owner = ownerKey(req);
    res.json({ reservations: owner ? await repository.listOwn(owner) : [] });
  });

  router.post('/reservations', requireBookingRequest, json({ limit: '4kb', inflate: false }), async (req, res) => {
    const owner = requireOwner(req);
    const { chargerId, startsAt, durationHours } = bookingBody.parse(req.body);
    const result = await repository.create(owner, chargerId, startsAt, durationHours);
    if (result.status !== 'created') {
      const { status, code, message } = bookingErrors[result.status];
      throw new HttpError(status, code, message);
    }
    res.status(201).json({ reservation: result.reservation });
  });

  router.delete('/reservations/:id', requireBookingRequest, async (req, res) => {
    const owner = requireOwner(req);
    const { id } = reservationParams.parse(req.params);
    if (!await repository.cancel(owner, id)) {
      throw new HttpError(404, 'RESERVATION_NOT_FOUND', 'Reservation not found.');
    }
    res.sendStatus(204);
  });

  return router;
}
