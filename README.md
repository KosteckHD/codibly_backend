# Green Current API

Node.js, Express and PostgreSQL API for the [Green Current web application](https://github.com/KosteckHD/codibly_frontend).

## Local setup

Use Node.js 24, npm and Docker Compose. In PowerShell:

```powershell
npm ci
Copy-Item .env.example .env
docker compose up -d --wait
npm run db:migrate
npm run dev
```

The development API listens on `127.0.0.1:3107` and allows browser writes from `http://localhost:5173` by default. The migration seeds three example chargers. Use `npm run build` and `npm start` to run the compiled API.

## Endpoints

| Request | Result |
| --- | --- |
| `GET /api/health` | HTTP process status |
| `GET /api/energy-mix` | Three UK days with fuel averages, clean share, interval coverage and a half-hourly clean share series |
| `GET /api/charging-window?durationHours=3` | Best contiguous interval of 1–6 hours, or a null window, with forecast coverage |
| `GET /api/chargers` | Charger IDs, names and locations |
| `GET /api/chargers/:id/occupancy?from=…&to=…` | Public busy intervals intersecting an increasing range of up to 32 days |
| `POST /api/session` | Sets the HTTP-only anonymous session cookie if absent |
| `GET /api/reservations` | The current browser session's bookings and their cancellation status |
| `POST /api/reservations` | Accepts `chargerId`, `startsAt` with an explicit offset and integer `durationHours` from 1 to 6 |
| `DELETE /api/reservations/:id` | Cancels a booking owned by the session |

Writes require `Origin` to match `WEB_ORIGIN` and the header `X-Booking-Request: 1`. A booking conflict returns `409 CHARGER_OCCUPIED`. The public occupancy response contains dates only. Errors use an `error` object with `code` and `message`.

Each day's `cleanTimeline` contains `startsAt` in UTC and `shares` in chronological order. Each entry covers 30 elapsed minutes. `null` marks missing data and `0` marks a measured zero. London clock changes produce 46 or 50 entries.

## Key decisions

- The forecast uses calendar days in `Europe/London`. Tomorrow and the day after are the search horizon. The sliding window breaks at missing half-hours and can cross midnight or a clock change. Daily averages use available intervals, with counts to show incomplete days.
- Both forecast endpoints share a four-second upstream deadline and the same five-minute in-process cache. On upstream failure, a recent snapshot can be returned as stale for up to 30 minutes from its fetch time. Booking remains independent of the energy feed. [Carbon Intensity API](https://carbon-intensity.github.io/api-definitions/?shell#get-generation-from-to).
- PostgreSQL stores timestamps with time zone and enforces non-overlapping active intervals per charger. Locking the charger row before inserting serializes competing writes; bookings for other chargers can proceed independently. An adjacent booking can begin when the previous one ends. [PostgreSQL range constraints](https://www.postgresql.org/docs/17/rangetypes.html#RANGETYPES-CONSTRAINT).
- The browser keeps the anonymous booking cookie and the database stores its hash. The production frontend should forward `/api/*` to this service under the frontend origin, so the booking cookie stays first-party.

## Verification

```powershell
npm run typecheck
npm run build
npm test
docker compose exec -T postgres createdb -U codibly codibly_test
npm run test:db
```

Create `codibly_test` once. `test:db` migrates the dedicated test database and removes the bookings and chargers it creates. Forecast tests prioritize 23- and 25-hour days, midnight, gaps, inactive forecasts and invalid input. Database tests exercise concurrent writes, time boundaries, occupancy and cancellation ownership because errors there affect availability and other drivers.

## Hosting

Set `DATABASE_URL` to the hosted PostgreSQL instance, apply migrations before starting the API and set `NODE_ENV=production` and `WEB_ORIGIN` to the HTTPS origin of the published web app. Keep database credentials in the API environment.
