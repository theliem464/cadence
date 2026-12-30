-- ============================================================
-- 0006: Availability & booking
-- ============================================================
CREATE TYPE override_kind AS ENUM ('UNAVAILABLE', 'EXTRA_AVAILABLE');
CREATE TYPE approval_mode AS ENUM ('AUTO', 'MANUAL');
CREATE TYPE booking_status AS ENUM ('PENDING', 'ACCEPTED', 'DECLINED', 'PROPOSE_NEW_TIME', 'CANCELLED', 'EXPIRED');
CREATE TYPE actor_side AS ENUM ('HOST', 'GUEST');

CREATE TABLE availability_rules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  day_of_week smallint NOT NULL,
  start_time time NOT NULL,
  end_time time NOT NULL,
  timezone varchar(64) NOT NULL,
  is_enabled boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT availability_rules_dow_check CHECK (day_of_week BETWEEN 0 AND 6),
  CONSTRAINT availability_rules_time_check CHECK (end_time > start_time)
);
CREATE INDEX availability_rules_user_dow_idx ON availability_rules (user_id, day_of_week);
CREATE TRIGGER availability_rules_set_updated_at BEFORE UPDATE ON availability_rules FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE date_overrides (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  date date NOT NULL,
  kind override_kind NOT NULL,
  start_time time,
  end_time time,
  timezone varchar(64) NOT NULL,
  reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT date_overrides_time_shape CHECK (
    (start_time IS NULL AND end_time IS NULL) OR (start_time IS NOT NULL AND end_time IS NOT NULL AND end_time > start_time)
  ),
  CONSTRAINT date_overrides_kind_shape CHECK (kind = 'UNAVAILABLE' OR start_time IS NOT NULL)
);
CREATE UNIQUE INDEX date_overrides_user_date_time_uidx ON date_overrides (user_id, date, start_time) NULLS NOT DISTINCT;
CREATE TRIGGER date_overrides_set_updated_at BEFORE UPDATE ON date_overrides FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE booking_types (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name varchar(160) NOT NULL,
  slug varchar(80) NOT NULL,
  description text,
  duration_minutes smallint NOT NULL,
  buffer_before_minutes smallint NOT NULL DEFAULT 0,
  buffer_after_minutes smallint NOT NULL DEFAULT 0,
  min_notice_minutes int NOT NULL DEFAULT 120,
  max_days_ahead int NOT NULL DEFAULT 30,
  approval_mode approval_mode NOT NULL DEFAULT 'AUTO',
  timezone varchar(64) NOT NULL DEFAULT 'Asia/Ho_Chi_Minh',
  location_text text,
  meeting_url text,
  color varchar(16),
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  CONSTRAINT booking_types_duration_check CHECK (duration_minutes IN (15, 30, 60)),
  CONSTRAINT booking_types_buffer_check CHECK (buffer_before_minutes >= 0 AND buffer_after_minutes >= 0),
  CONSTRAINT booking_types_notice_check CHECK (min_notice_minutes >= 0 AND max_days_ahead BETWEEN 1 AND 365),
  CONSTRAINT booking_types_slug_check CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$')
);
CREATE UNIQUE INDEX booking_types_slug_uidx ON booking_types (lower(slug)) WHERE deleted_at IS NULL;
CREATE INDEX booking_types_owner_idx ON booking_types (owner_id) WHERE deleted_at IS NULL;
CREATE TRIGGER booking_types_set_updated_at BEFORE UPDATE ON booking_types FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE bookings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  booking_type_id uuid NOT NULL REFERENCES booking_types(id) ON DELETE RESTRICT,
  host_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  guest_name varchar(160) NOT NULL,
  guest_email citext NOT NULL,
  guest_phone varchar(30),
  guest_timezone varchar(64) NOT NULL,
  start_at timestamptz NOT NULL,
  end_at timestamptz NOT NULL,
  buffer_before_minutes smallint NOT NULL DEFAULT 0,
  buffer_after_minutes smallint NOT NULL DEFAULT 0,
  -- [start - buffer_before, end + buffer_after) — tính bởi trigger bên dưới (generated column không dùng được vì timestamptz - interval là stable)
  reserved_range tstzrange NOT NULL,
  status booking_status NOT NULL DEFAULT 'PENDING',
  proposed_start_at timestamptz,
  proposed_end_at timestamptz,
  proposed_by actor_side,
  status_reason text,
  expires_at timestamptz,
  guest_message text,
  guest_token_hash text NOT NULL UNIQUE,
  idempotency_key text,
  responded_at timestamptz,
  cancelled_at timestamptz,
  cancelled_by actor_side,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT bookings_time_check CHECK (end_at > start_at),
  CONSTRAINT bookings_buffer_check CHECK (buffer_before_minutes >= 0 AND buffer_after_minutes >= 0),
  CONSTRAINT bookings_proposal_shape CHECK (
    (proposed_start_at IS NULL AND proposed_end_at IS NULL AND proposed_by IS NULL)
    OR (proposed_start_at IS NOT NULL AND proposed_end_at IS NOT NULL AND proposed_end_at > proposed_start_at AND proposed_by IS NOT NULL)
  ),
  CONSTRAINT bookings_pending_expiry_check CHECK ((status = 'PENDING') = (expires_at IS NOT NULL)),
  CONSTRAINT bookings_host_no_overlap EXCLUDE USING gist (host_id WITH =, reserved_range WITH &&)
    WHERE (status IN ('PENDING', 'ACCEPTED')),
  CONSTRAINT bookings_idempotency_uk UNIQUE (booking_type_id, idempotency_key)
);
CREATE INDEX bookings_host_start_idx ON bookings (host_id, start_at);
CREATE INDEX bookings_pending_expiry_idx ON bookings (status, expires_at) WHERE status = 'PENDING';
CREATE INDEX bookings_guest_email_created_idx ON bookings (guest_email, created_at DESC);
CREATE INDEX bookings_type_start_idx ON bookings (booking_type_id, start_at);
CREATE TRIGGER bookings_set_updated_at BEFORE UPDATE ON bookings FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE OR REPLACE FUNCTION bookings_set_reserved_range() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  NEW.reserved_range := tstzrange(
    NEW.start_at - (NEW.buffer_before_minutes::double precision * interval '1 minute'),
    NEW.end_at + (NEW.buffer_after_minutes::double precision * interval '1 minute'),
    '[)'
  );
  RETURN NEW;
END $$;
CREATE TRIGGER bookings_reserved_range_biu BEFORE INSERT OR UPDATE OF start_at, end_at, buffer_before_minutes, buffer_after_minutes ON bookings
  FOR EACH ROW EXECUTE FUNCTION bookings_set_reserved_range();