import { createServer } from 'node:http';
import { z } from 'zod';
import { createApp } from './app.js';
import { createPool } from './db/pool.js';

const config = z.object({
  PORT: z.coerce.number().int().min(1).max(65535).default(3107),
  WEB_ORIGIN: z.url({ protocol: /^https?$/ })
    .refine((value) => value === new URL(value).origin, 'Use an origin without a path.'),
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
}).parse(process.env);

const secureCookies = config.NODE_ENV === 'production';
if (secureCookies && !config.WEB_ORIGIN.startsWith('https://')) {
  throw new Error('Production WEB_ORIGIN must use HTTPS.');
}

const pool = createPool();
const app = createApp({ pool, webOrigin: config.WEB_ORIGIN, secureCookies });
const server = createServer({ requestTimeout: 15_000, headersTimeout: 10_000 }, app);

const host = secureCookies ? '0.0.0.0' : '127.0.0.1';
server.listen(config.PORT, host, () => console.log(`API listening on ${host}:${config.PORT}`));

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => server.close(() => { void pool.end(); }));
}
