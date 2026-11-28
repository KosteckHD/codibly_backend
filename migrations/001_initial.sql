CREATE EXTENSION IF NOT EXISTS btree_gist;

CREATE TABLE chargers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  location text NOT NULL
);

CREATE TABLE reservations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  charger_id uuid NOT NULL REFERENCES chargers(id),
  owner_key bytea NOT NULL CHECK (octet_length(owner_key) = 32),
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  duration_hours smallint NOT NULL CHECK (duration_hours BETWEEN 1 AND 6),
  canceled_at timestamptz,
  CONSTRAINT reservation_duration_matches CHECK (
    ends_at = starts_at + make_interval(hours => duration_hours)
  ),
  CONSTRAINT reservations_no_overlap EXCLUDE USING gist (
    charger_id WITH =, tstzrange(starts_at, ends_at, '[)') WITH &&
  ) WHERE (canceled_at IS NULL)
);

CREATE INDEX reservations_owner_start_idx ON reservations (owner_key, starts_at, id);

INSERT INTO chargers (name, location) VALUES
  ('Southbank 01', 'South Bank, London'),
  ('Temple Meads 01', 'Temple Meads, Bristol'),
  ('Piccadilly 01', 'Piccadilly, Manchester');
