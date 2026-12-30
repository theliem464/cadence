-- ============================================================
-- 0007: Reminders, notifications, push, webhooks, audit, settings
-- ============================================================
CREATE TYPE notification_type AS ENUM (
  'EVENT_REMINDER', 'INVITED_TO_EVENT', 'INVITED_TO_NOTE',
  'BOOKING_PENDING', 'BOOKING_ACCEPTED', 'BOOKING_DECLINED', 'BOOKING_PROPOSED', 'BOOKING_CANCELLED',
  'ACCESS_CHANGED', 'NEW_COMMENT', 'MENTION', 'SECURITY_ALERT'
);
CREATE TYPE notification_channel AS ENUM ('IN_APP', 'EMAIL', 'PUSH', 'TELEGRAM', 'ZALO');
CREATE TYPE delivery_status AS ENUM ('SCHEDULED', 'SENT', 'SKIPPED', 'FAILED');
CREATE TYPE webhook_provider AS ENUM ('TELEGRAM', 'ZALO');

CREATE TABLE notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type notification_type NOT NULL,
  title text NOT NULL,
  body text NOT NULL,
  data jsonb NOT NULL DEFAULT '{}'::jsonb,
  is_security boolean NOT NULL DEFAULT false,
  is_read boolean NOT NULL DEFAULT false,
  read_at timestamptz,
  dedupe_key text UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz
);
CREATE INDEX notifications_user_read_created_idx ON notifications (user_id, is_read, created_at DESC);
CREATE INDEX notifications_user_created_idx ON notifications (user_id, created_at DESC);

CREATE TABLE notification_preferences (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type notification_type NOT NULL,
  channel notification_channel NOT NULL,
  is_enabled boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT notification_preferences_uk UNIQUE (user_id, type, channel)
);
CREATE TRIGGER notification_preferences_set_updated_at BEFORE UPDATE ON notification_preferences FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE push_subscriptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  endpoint text NOT NULL UNIQUE,
  p256dh text NOT NULL,
  auth_secret bytea NOT NULL,
  platform varchar(16) NOT NULL DEFAULT 'WEB' CHECK (platform IN ('WEB', 'IOS', 'ANDROID')),
  device_name text,
  is_active boolean NOT NULL DEFAULT true,
  failure_count smallint NOT NULL DEFAULT 0,
  last_success_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX push_subscriptions_user_active_idx ON push_subscriptions (user_id) WHERE is_active;
CREATE TRIGGER push_subscriptions_set_updated_at BEFORE UPDATE ON push_subscriptions FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE webhooks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider webhook_provider NOT NULL,
  config_ciphertext bytea NOT NULL,
  config_iv bytea NOT NULL,
  config_tag bytea NOT NULL,
  target_host varchar(255) NOT NULL,
  events text[] NOT NULL DEFAULT '{}',
  is_active boolean NOT NULL DEFAULT true,
  last_error text,
  last_delivery_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX webhooks_user_idx ON webhooks (user_id);
CREATE INDEX webhooks_events_gin_idx ON webhooks USING GIN (events);
CREATE TRIGGER webhooks_set_updated_at BEFORE UPDATE ON webhooks FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE reminders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  offset_minutes int NOT NULL,
  is_enabled boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT reminders_offset_nonnegative CHECK (offset_minutes >= 0),
  CONSTRAINT reminders_event_user_offset_uk UNIQUE (event_id, user_id, offset_minutes)
);
CREATE INDEX reminders_user_idx ON reminders (user_id);
CREATE TRIGGER reminders_set_updated_at BEFORE UPDATE ON reminders FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE reminder_deliveries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reminder_id uuid NOT NULL REFERENCES reminders(id) ON DELETE CASCADE,
  occurrence_key text NOT NULL,
  fire_at timestamptz NOT NULL,
  dedupe_key text NOT NULL UNIQUE,
  status delivery_status NOT NULL DEFAULT 'SCHEDULED',
  attempts smallint NOT NULL DEFAULT 0,
  job_id text,
  sent_at timestamptz,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX reminder_deliveries_scheduled_idx ON reminder_deliveries (status, fire_at) WHERE status = 'SCHEDULED';
CREATE INDEX reminder_deliveries_reminder_idx ON reminder_deliveries (reminder_id);
CREATE TRIGGER reminder_deliveries_set_updated_at BEFORE UPDATE ON reminder_deliveries FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE audit_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_id uuid REFERENCES users(id) ON DELETE SET NULL,
  actor_role global_role,
  action text NOT NULL,
  resource_type varchar(40),
  resource_id uuid,
  target_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  changes jsonb NOT NULL DEFAULT '{}'::jsonb,
  ip_address inet,
  user_agent text,
  request_id text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX audit_logs_created_idx ON audit_logs (created_at DESC);
CREATE INDEX audit_logs_actor_created_idx ON audit_logs (actor_id, created_at DESC);
CREATE INDEX audit_logs_resource_created_idx ON audit_logs (resource_type, resource_id, created_at DESC);
CREATE INDEX audit_logs_target_user_idx ON audit_logs (target_user_id);
CREATE INDEX audit_logs_changes_gin_idx ON audit_logs USING GIN (changes);
CREATE TRIGGER audit_logs_append_only_upd BEFORE UPDATE OR DELETE ON audit_logs
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
CREATE TRIGGER audit_logs_append_only_trunc BEFORE TRUNCATE ON audit_logs
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();

CREATE TABLE system_settings (
  key text PRIMARY KEY,
  value jsonb NOT NULL,
  updated_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER system_settings_set_updated_at BEFORE UPDATE ON system_settings FOR EACH ROW EXECUTE FUNCTION set_updated_at();

INSERT INTO system_settings (key, value) VALUES
  ('registration_enabled', 'true'::jsonb),
  ('public_share_links_enabled', 'true'::jsonb),
  ('trash_retention_days', '30'::jsonb),
  ('default_storage_quota_bytes', '1073741824'::jsonb),
  ('max_file_size_bytes', '26214400'::jsonb),
  ('allowed_mime_types', '["image/png","image/jpeg","image/gif","image/webp","application/pdf","text/plain","text/markdown","video/mp4","audio/mpeg"]'::jsonb),
  ('embed_domains_allowlist', '["youtube.com","www.youtube.com","youtu.be","vimeo.com","player.vimeo.com","www.google.com","maps.google.com","www.openstreetmap.org"]'::jsonb),
  ('webhook_allowed_hosts', '["api.telegram.org","openapi.zalo.me","oa.zalo.me"]'::jsonb)
ON CONFLICT (key) DO NOTHING;