import pg from 'pg';
import { z } from 'zod';

const dbUrl = z.url({ protocol: /^postgres(?:ql)?$/ });

export function createPool(connectionString = process.env.DATABASE_URL) {
  const pool = new pg.Pool({
    connectionString: dbUrl.parse(connectionString),
    max: 5,
    connectionTimeoutMillis: 3_000,
    idleTimeoutMillis: 30_000,
    statement_timeout: 5_000,
  });

  pool.on('error', (error) => console.error('Idle database connection failed', { name: error.name }));
  return pool;
}
