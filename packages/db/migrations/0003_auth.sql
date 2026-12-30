-- ============================================================
-- 0003: Auth & account security
-- ============================================================
CREATE TYPE global_role AS ENUM ('SUPER_ADMIN', 'ADMIN', 'USER');
CREATE TYPE user_status AS ENUM ('ACTIVE', 'LOCKED', 'DISABLED', 'PENDING_DELETION');
CREATE TYPE oauth_provider AS ENUM ('GOOGLE', 'GITHUB', 'MICROSOFT');
CREATE TYPE verification_type AS ENUM ('EMAIL_VERIFY', 'PASSWORD_RESET', 'EMAIL_CHANGE', 'PHONE_CHANGE');
CREATE TYPE otp_purpose AS ENUM ('LOGIN', 'REGISTER', 'VERIFY_PHONE', 'CHANGE_PHONE');
CREATE TYPE login_method AS ENUM ('PASSWORD', 'OTP', 'OAUTH_GOOGLE', 'OAUTH_GITHUB', 'OAUTH_MICROSOFT', 'RECOVERY_CODE');

CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email citext UNIQUE,
  email_verified_at timestamptz,
  phone varchar(20) UNIQUE,
  phone_verified_at timestamptz,
  password_hash text,
  display_name varchar(120) NOT NULL,
  avatar_key text,
  global_role global_role NOT NULL DEFAULT 'USER',
  status user_status NOT NULL DEFAULT 'ACTIVE',
  storage_quota_bytes bigint NOT NULL DEFAULT 1073741824,
  storage_used_bytes bigint NOT NULL DEFAULT 0,
  password_changed_at timestamptz,
  last_login_at timestamptz,
  deleted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT users_contact_check CHECK (num_nonnulls(email, phone) >= 1),
  CONSTRAINT users_storage_nonnegative CHECK (storage_used_bytes >= 0 AND storage_quota_bytes >= 0),
  CONSTRAINT users_display_name_not_blank CHECK (length(btrim(display_name)) > 0)
);
CREATE INDEX users_global_role_idx ON users (global_role);
CREATE INDEX users_status_idx ON users (status);
CREATE INDEX users_deleted_at_idx ON users (deleted_at);
CREATE TRIGGER users_set_updated_at BEFORE UPDATE ON users FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE user_preferences (
  user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  timezone varchar(64) NOT NULL DEFAULT 'Asia/Ho_Chi_Minh',
  locale varchar(5) NOT NULL DEFAULT 'vi' CHECK (locale IN ('vi', 'en')),
  time_format varchar(4) NOT NULL DEFAULT '24h' CHECK (time_format IN ('12h', '24h')),
  date_format varchar(12) NOT NULL DEFAULT 'DD/MM/YYYY' CHECK (date_format IN ('DD/MM/YYYY', 'YYYY-MM-DD')),
  week_start varchar(4) NOT NULL DEFAULT 'Mon' CHECK (week_start IN ('Mon', 'Sun')),
  theme varchar(8) NOT NULL DEFAULT 'system' CHECK (theme IN ('light', 'dark', 'system')),
  quiet_hours_start time,
  quiet_hours_end time,
  default_reminder_offsets jsonb NOT NULL DEFAULT '[1440, 60, 15]'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT user_preferences_quiet_hours_pair CHECK ((quiet_hours_start IS NULL) = (quiet_hours_end IS NULL))
);
CREATE TRIGGER user_preferences_set_updated_at BEFORE UPDATE ON user_preferences FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE auth_identities (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider oauth_provider NOT NULL,
  provider_account_id text NOT NULL,
  email citext,
  email_verified boolean NOT NULL DEFAULT false,
  linked_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT auth_identities_provider_account_uk UNIQUE (provider, provider_account_id),
  CONSTRAINT auth_identities_user_provider_uk UNIQUE (user_id, provider)
);
CREATE TRIGGER auth_identities_set_updated_at BEFORE UPDATE ON auth_identities FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  family_id uuid NOT NULL,
  device_name text,
  browser text,
  os text,
  ip_address inet,
  user_agent text,
  last_active_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  revoke_reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX sessions_user_id_revoked_at_idx ON sessions (user_id, revoked_at);
CREATE INDEX sessions_family_id_idx ON sessions (family_id);
CREATE INDEX sessions_expires_at_idx ON sessions (expires_at);
CREATE TRIGGER sessions_set_updated_at BEFORE UPDATE ON sessions FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE refresh_tokens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id uuid NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  family_id uuid NOT NULL,
  token_hash text NOT NULL UNIQUE,
  parent_id uuid REFERENCES refresh_tokens(id) ON DELETE SET NULL,
  replaced_by_id uuid REFERENCES refresh_tokens(id) ON DELETE SET NULL,
  issued_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX refresh_tokens_session_id_idx ON refresh_tokens (session_id);
CREATE INDEX refresh_tokens_family_id_idx ON refresh_tokens (family_id);
CREATE INDEX refresh_tokens_expires_at_idx ON refresh_tokens (expires_at);

CREATE TABLE verification_tokens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type verification_type NOT NULL,
  token_hash text NOT NULL UNIQUE,
  payload jsonb,
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX verification_tokens_user_type_idx ON verification_tokens (user_id, type);

CREATE TABLE otp_codes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid REFERENCES users(id) ON DELETE CASCADE,
  phone varchar(20) NOT NULL,
  purpose otp_purpose NOT NULL,
  code_hash text NOT NULL,
  expires_at timestamptz NOT NULL,
  attempts smallint NOT NULL DEFAULT 0,
  max_attempts smallint NOT NULL DEFAULT 5,
  last_sent_at timestamptz NOT NULL DEFAULT now(),
  consumed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT otp_codes_max_attempts_check CHECK (max_attempts = 5),
  CONSTRAINT otp_codes_attempts_check CHECK (attempts >= 0 AND attempts <= max_attempts)
);
CREATE INDEX otp_codes_phone_purpose_created_idx ON otp_codes (phone, purpose, created_at DESC);
CREATE INDEX otp_codes_expires_at_idx ON otp_codes (expires_at);

CREATE TABLE totp_secrets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  secret_ciphertext bytea,
  secret_iv bytea,
  secret_tag bytea,
  enabled_at timestamptz,
  last_used_step bigint,
  failed_attempts smallint NOT NULL DEFAULT 0,
  locked_until timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT totp_secrets_enabled_shape CHECK (
    enabled_at IS NULL OR (secret_ciphertext IS NOT NULL AND secret_iv IS NOT NULL AND secret_tag IS NOT NULL)
  )
);
CREATE TRIGGER totp_secrets_set_updated_at BEFORE UPDATE ON totp_secrets FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE recovery_codes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  code_hash text NOT NULL UNIQUE,
  used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX recovery_codes_user_id_idx ON recovery_codes (user_id);

CREATE TABLE login_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  email_attempted citext,
  success boolean NOT NULL,
  method login_method NOT NULL,
  ip_address inet,
  device_name text,
  browser text,
  os text,
  failure_reason text,
  is_new_ip boolean NOT NULL DEFAULT false,
  is_new_device boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX login_logs_user_created_idx ON login_logs (user_id, created_at DESC);
CREATE INDEX login_logs_ip_created_idx ON login_logs (ip_address, created_at DESC);
CREATE INDEX login_logs_created_idx ON login_logs (created_at DESC);
CREATE TRIGGER login_logs_append_only_upd BEFORE UPDATE OR DELETE ON login_logs
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
CREATE TRIGGER login_logs_append_only_trunc BEFORE TRUNCATE ON login_logs
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();