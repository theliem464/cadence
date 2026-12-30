-- ============================================================
-- 0005: Two-level RBAC (members, invites, public share links)
-- Mỗi bảng dùng exclusive arc folder_id / note_id / calendar_id để có FK thật.
-- ============================================================
CREATE TYPE resource_role AS ENUM ('OWNER', 'EDITOR', 'COMMENTER', 'VIEWER');
CREATE TYPE invite_status AS ENUM ('PENDING', 'ACCEPTED', 'REVOKED', 'EXPIRED');
CREATE TYPE share_permission AS ENUM ('VIEW', 'COMMENT', 'EDIT');

CREATE TABLE resource_members (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  folder_id uuid REFERENCES folders(id) ON DELETE CASCADE,
  note_id uuid REFERENCES notes(id) ON DELETE CASCADE,
  calendar_id uuid REFERENCES calendars(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role resource_role NOT NULL,
  granted_by uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT resource_members_one_target CHECK (num_nonnulls(folder_id, note_id, calendar_id) = 1)
);
CREATE UNIQUE INDEX resource_members_folder_user_uidx ON resource_members (folder_id, user_id) WHERE folder_id IS NOT NULL;
CREATE UNIQUE INDEX resource_members_note_user_uidx ON resource_members (note_id, user_id) WHERE note_id IS NOT NULL;
CREATE UNIQUE INDEX resource_members_calendar_user_uidx ON resource_members (calendar_id, user_id) WHERE calendar_id IS NOT NULL;
CREATE UNIQUE INDEX resource_members_folder_owner_uidx ON resource_members (folder_id) WHERE folder_id IS NOT NULL AND role = 'OWNER';
CREATE UNIQUE INDEX resource_members_note_owner_uidx ON resource_members (note_id) WHERE note_id IS NOT NULL AND role = 'OWNER';
CREATE UNIQUE INDEX resource_members_calendar_owner_uidx ON resource_members (calendar_id) WHERE calendar_id IS NOT NULL AND role = 'OWNER';
CREATE INDEX resource_members_user_idx ON resource_members (user_id);
CREATE TRIGGER resource_members_set_updated_at BEFORE UPDATE ON resource_members FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE invites (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  folder_id uuid REFERENCES folders(id) ON DELETE CASCADE,
  note_id uuid REFERENCES notes(id) ON DELETE CASCADE,
  calendar_id uuid REFERENCES calendars(id) ON DELETE CASCADE,
  email citext NOT NULL,
  role resource_role NOT NULL,
  token_hash text NOT NULL UNIQUE,
  invited_by uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL,
  status invite_status NOT NULL DEFAULT 'PENDING',
  resend_count smallint NOT NULL DEFAULT 0,
  last_sent_at timestamptz,
  accepted_at timestamptz,
  accepted_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT invites_one_target CHECK (num_nonnulls(folder_id, note_id, calendar_id) = 1),
  CONSTRAINT invites_role_not_owner CHECK (role <> 'OWNER')
);
CREATE UNIQUE INDEX invites_pending_folder_email_uidx ON invites (folder_id, email) WHERE folder_id IS NOT NULL AND status = 'PENDING';
CREATE UNIQUE INDEX invites_pending_note_email_uidx ON invites (note_id, email) WHERE note_id IS NOT NULL AND status = 'PENDING';
CREATE UNIQUE INDEX invites_pending_calendar_email_uidx ON invites (calendar_id, email) WHERE calendar_id IS NOT NULL AND status = 'PENDING';
CREATE INDEX invites_email_idx ON invites (email);
CREATE INDEX invites_expires_pending_idx ON invites (expires_at) WHERE status = 'PENDING';
CREATE TRIGGER invites_set_updated_at BEFORE UPDATE ON invites FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE share_links (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  folder_id uuid REFERENCES folders(id) ON DELETE CASCADE,
  note_id uuid REFERENCES notes(id) ON DELETE CASCADE,
  calendar_id uuid REFERENCES calendars(id) ON DELETE CASCADE,
  token_hash text NOT NULL UNIQUE,
  token_ciphertext bytea NOT NULL,
  token_iv bytea NOT NULL,
  token_tag bytea NOT NULL,
  permission share_permission NOT NULL DEFAULT 'VIEW',
  password_hash text,
  allow_attachment_download boolean NOT NULL DEFAULT false,
  expires_at timestamptz,
  is_revoked boolean NOT NULL DEFAULT false,
  revoked_at timestamptz,
  created_by uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  access_count bigint NOT NULL DEFAULT 0,
  last_accessed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT share_links_one_target CHECK (num_nonnulls(folder_id, note_id, calendar_id) = 1),
  CONSTRAINT share_links_revoked_shape CHECK ((is_revoked = false AND revoked_at IS NULL) OR (is_revoked = true AND revoked_at IS NOT NULL))
);
CREATE UNIQUE INDEX share_links_folder_active_uidx ON share_links (folder_id) WHERE folder_id IS NOT NULL AND is_revoked = false;
CREATE UNIQUE INDEX share_links_note_active_uidx ON share_links (note_id) WHERE note_id IS NOT NULL AND is_revoked = false;
CREATE UNIQUE INDEX share_links_calendar_active_uidx ON share_links (calendar_id) WHERE calendar_id IS NOT NULL AND is_revoked = false;
CREATE INDEX share_links_expires_idx ON share_links (expires_at);
CREATE TRIGGER share_links_set_updated_at BEFORE UPDATE ON share_links FOR EACH ROW EXECUTE FUNCTION set_updated_at();