import pg from 'pg';
import type { Pool } from 'pg';

type Reservation = {
  id: string;
  chargerId: string;
  startsAt: Date;
  endsAt: Date;
  durationHours: number;
  canceledAt: Date | null;
};

const reservationColumns = `
  id, charger_id AS "chargerId", starts_at AS "startsAt", ends_at AS "endsAt",
  duration_hours AS "durationHours", canceled_at AS "canceledAt"
`;

export function createReservationRepository(pool: Pool) {
  return {
    async listChargers() {
      const result = await pool.query<{ id: string; name: string; location: string }>(
        'SELECT id, name, location FROM chargers ORDER BY name, id',
      );
      return result.rows;
    },

    async listOccupancy(chargerId: string, from: string, to: string) {
      const result = await pool.query<{ startsAt: Date | null; endsAt: Date | null }>(`
        SELECT r.starts_at AS "startsAt", r.ends_at AS "endsAt"
        FROM chargers c
        LEFT JOIN reservations r ON r.charger_id = c.id
          AND r.canceled_at IS NULL
          AND tstzrange(r.starts_at, r.ends_at, '[)') && tstzrange($2, $3, '[)')
        WHERE c.id = $1
        ORDER BY r.starts_at
      `, [chargerId, from, to]);

      if (result.rows.length === 0) return null;
      return result.rows.filter(({ startsAt }) => startsAt !== null);
    },

    async listOwn(owner: Buffer) {
      const result = await pool.query<Reservation>(`
        SELECT ${reservationColumns} FROM reservations WHERE owner_key = $1 ORDER BY starts_at, id
      `, [owner]);
      return result.rows;
    },

    async create(owner: Buffer, chargerId: string, startsAt: string, durationHours: number) {
      try {
        // Serialize booking writes per charger before the exclusion check to avoid deadlocks.
        // If the charger does not exist, the foreign key reports it as missing.
        const result = await pool.query<Reservation>(`
          WITH locked_charger AS (
            SELECT id FROM chargers WHERE id = $1 FOR NO KEY UPDATE
          )
          INSERT INTO reservations (charger_id, owner_key, starts_at, ends_at, duration_hours)
          SELECT COALESCE((SELECT id FROM locked_charger), $1), $2, $3::timestamptz,
            $3::timestamptz + make_interval(hours => $4::integer), $4
          WHERE $3::timestamptz >= statement_timestamp()
          RETURNING ${reservationColumns}
        `, [chargerId, owner, startsAt, durationHours]);

        const [reservation] = result.rows;
        return reservation ? { status: 'created', reservation } as const : { status: 'past' } as const;
      } catch (error) {
        if (error instanceof pg.DatabaseError) {
          if (error.code === '23P01' && error.constraint === 'reservations_no_overlap') {
            return { status: 'occupied' } as const;
          }
          if (error.code === '23503' && error.constraint === 'reservations_charger_id_fkey') {
            return { status: 'missing_charger' } as const;
          }
        }
        throw error;
      }
    },

    async cancel(owner: Buffer, id: string) {
      const result = await pool.query(`
        UPDATE reservations SET canceled_at = COALESCE(canceled_at, statement_timestamp())
        WHERE id = $1 AND owner_key = $2
      `, [id, owner]);
      return result.rowCount === 1;
    },
  };
}
