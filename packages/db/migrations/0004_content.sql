-- ============================================================
-- 0004: Notes, folders, calendar, events, comments
-- ============================================================
CREATE TYPE version_kind AS ENUM ('AUTO', 'MANUAL', 'ROLLBACK');
CREATE TYPE attachment_kind AS ENUM ('FILE', 'IMAGE', 'VIDEO');
CREATE TYPE attachment_status AS ENUM ('PENDING', 'READY', 'DELETED');
CREATE TYPE template_category AS ENUM ('MEETING_MINUTES', 'DAILY_PLAN', 'JOURNAL', 'TASK_CHECKLIST', 'CUSTOM');
CREATE TYPE calendar_privacy AS ENUM ('FULL_DETAILS', 'BUSY_ONLY', 'PRIVATE');
CREATE TYPE event_visibility AS ENUM ('FULL_DETAILS', 'BUSY_ONLY', 'PRIVATE');
CREATE TYPE event_status AS ENUM ('CONFIRMED', 'TENTATIVE', 'CANCELLED');
CREATE TYPE exception_action AS ENUM ('CANCELLED', 'MODIFIED');
CREATE TYPE rsvp_status AS ENUM ('NEEDS_ACTION', 'ACCEPTED', 'DECLINED', 'TENTATIVE');

-- ---------- Folders (nested <= 10, no cycles) ----------
CREATE OR REPLACE FUNCTION folders_enforce_tree() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  v_parent_depth smallint;
  v_height smallint;
  v_cycle boolean;
BEGIN
  IF NEW.parent_id IS NULL THEN
    NEW.depth := 1;
  ELSE
    IF NEW.parent_id = NEW.id THEN
      RAISE EXCEPTION 'folder cannot be its own parent' USING ERRCODE = '23514';
    END IF;
    SELECT depth INTO v_parent_depth FROM folders WHERE id = NEW.parent_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'parent folder not found' USING ERRCODE = '23503';
    END IF;
    IF TG_OP = 'UPDATE' THEN
      WITH RECURSIVE ancestors AS (
        SELECT id, parent_id FROM folders WHERE id = NEW.parent_id
        UNION ALL
        SELECT f.id, f.parent_id FROM folders f JOIN ancestors a ON f.id = a.parent_id
      )
      SELECT EXISTS (SELECT 1 FROM ancestors WHERE id = NEW.id) INTO v_cycle;
      IF v_cycle THEN
        RAISE EXCEPTION 'folder cycle detected' USING ERRCODE = '23514';
      END IF;
    END IF;
    NEW.depth := v_parent_depth + 1;
    IF TG_OP = 'UPDATE' THEN
      WITH RECURSIVE subtree AS (
        SELECT id, depth FROM folders WHERE parent_id = OLD.id
        UNION ALL
        SELECT f.id, f.depth FROM folders f JOIN subtree s ON f.parent_id = s.id
      )
      SELECT coalesce(max(depth), OLD.depth) - OLD.depth INTO v_height FROM subtree;
      IF NEW.depth + v_height > 10 THEN
        RAISE EXCEPTION 'folder depth exceeds 10' USING ERRCODE = '23514';
      END IF;
    ELSIF NEW.depth > 10 THEN
      RAISE EXCEPTION 'folder depth exceeds 10' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION folders_after_move() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.depth <> OLD.depth THEN
    WITH RECURSIVE subtree AS (
      SELECT id FROM folders WHERE parent_id = NEW.id
      UNION ALL
      SELECT f.id FROM folders f JOIN subtree s ON f.parent_id = s.id
    )
    UPDATE folders f SET depth = f.depth + (NEW.depth - OLD.depth)
    FROM subtree s WHERE f.id = s.id;
  END IF;
  RETURN NULL;
END $$;

CREATE TABLE folders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  parent_id uuid REFERENCES folders(id) ON DELETE RESTRICT,
  name varchar(200) NOT NULL,
  color varchar(16),
  icon varchar(64),
  sort_order int NOT NULL DEFAULT 0,
  depth smallint NOT NULL DEFAULT 1,
  created_by uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  deleted_at timestamptz,
  deleted_by uuid REFERENCES users(id) ON DELETE SET NULL,
  purge_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT folders_name_not_blank CHECK (length(btrim(name)) > 0),
  CONSTRAINT folders_not_self_parent CHECK (parent_id IS NULL OR parent_id <> id),
  CONSTRAINT folders_depth_range CHECK (depth BETWEEN 1 AND 10),
  CONSTRAINT folders_purge_requires_deleted CHECK (purge_at IS NULL OR deleted_at IS NOT NULL)
);
CREATE INDEX folders_parent_id_idx ON folders (parent_id);
CREATE INDEX folders_owner_deleted_idx ON folders (owner_id, deleted_at);
CREATE UNIQUE INDEX folders_name_uidx ON folders (owner_id, parent_id, lower(name)) NULLS NOT DISTINCT WHERE deleted_at IS NULL;
CREATE TRIGGER folders_tree_biu BEFORE INSERT OR UPDATE OF parent_id ON folders
  FOR EACH ROW EXECUTE FUNCTION folders_enforce_tree();
CREATE TRIGGER folders_tree_aiu AFTER UPDATE OF parent_id ON folders
  FOR EACH ROW EXECUTE FUNCTION folders_after_move();
CREATE TRIGGER folders_set_updated_at BEFORE UPDATE ON folders FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ---------- Notes ----------
CREATE OR REPLACE FUNCTION notes_search_vector_update() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  NEW.search_vector :=
    setweight(to_tsvector('simple', f_unaccent(coalesce(NEW.title, ''))), 'A') ||
    setweight(to_tsvector('simple', f_unaccent(coalesce(NEW.content_text, ''))), 'B');
  RETURN NEW;
END $$;

CREATE TABLE notes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  folder_id uuid REFERENCES folders(id) ON DELETE SET NULL,
  title varchar(500) NOT NULL DEFAULT '',
  content_json jsonb NOT NULL DEFAULT '{"type":"doc","content":[]}'::jsonb,
  content_text text NOT NULL DEFAULT '',
  content_markdown text,
  version int NOT NULL DEFAULT 1,
  viewer_download_enabled boolean NOT NULL DEFAULT false,
  is_locked boolean NOT NULL DEFAULT false,
  lock_pin_hash text,
  lock_password_hash text,
  lock_failed_attempts smallint NOT NULL DEFAULT 0,
  lock_locked_until timestamptz,
  locked_at timestamptz,
  locked_by uuid REFERENCES users(id) ON DELETE SET NULL,
  last_edited_by uuid REFERENCES users(id) ON DELETE SET NULL,
  search_vector tsvector,
  deleted_at timestamptz,
  deleted_by uuid REFERENCES users(id) ON DELETE SET NULL,
  purge_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT notes_version_positive CHECK (version >= 1),
  CONSTRAINT notes_lock_shape CHECK (
    (is_locked = false AND lock_pin_hash IS NULL AND lock_password_hash IS NULL AND locked_at IS NULL)
    OR (is_locked = true AND (lock_pin_hash IS NOT NULL OR lock_password_hash IS NOT NULL) AND locked_at IS NOT NULL)
  ),
  CONSTRAINT notes_purge_requires_deleted CHECK (purge_at IS NULL OR deleted_at IS NOT NULL)
);
CREATE INDEX notes_folder_id_idx ON notes (folder_id) WHERE deleted_at IS NULL;
CREATE INDEX notes_owner_updated_idx ON notes (owner_id, updated_at DESC) WHERE deleted_at IS NULL;
CREATE INDEX notes_purge_at_idx ON notes (purge_at) WHERE deleted_at IS NOT NULL;
CREATE INDEX notes_search_vector_idx ON notes USING GIN (search_vector);
CREATE INDEX notes_title_trgm_idx ON notes USING GIN (title gin_trgm_ops);
CREATE INDEX notes_content_text_trgm_idx ON notes USING GIN (content_text gin_trgm_ops);
CREATE TRIGGER notes_search_vector_biu BEFORE INSERT OR UPDATE OF title, content_text ON notes
  FOR EACH ROW EXECUTE FUNCTION notes_search_vector_update();
CREATE TRIGGER notes_set_updated_at BEFORE UPDATE ON notes FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE note_user_states (
  note_id uuid NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  is_pinned boolean NOT NULL DEFAULT false,
  is_favorite boolean NOT NULL DEFAULT false,
  is_archived boolean NOT NULL DEFAULT false,
  last_viewed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (note_id, user_id)
);
CREATE INDEX note_user_states_user_idx ON note_user_states (user_id, is_pinned, is_favorite);
CREATE TRIGGER note_user_states_set_updated_at BEFORE UPDATE ON note_user_states FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE note_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  note_id uuid NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
  version_number int NOT NULL,
  title varchar(500) NOT NULL,
  content_json jsonb NOT NULL,
  content_text text NOT NULL,
  created_by uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind version_kind NOT NULL,
  source_version int,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT note_versions_number_positive CHECK (version_number >= 1),
  CONSTRAINT note_versions_unique UNIQUE (note_id, version_number)
);
CREATE INDEX note_versions_note_created_idx ON note_versions (note_id, created_at DESC);
CREATE INDEX note_versions_auto_idx ON note_versions (note_id, kind, created_at DESC);

CREATE TABLE tags (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name varchar(60) NOT NULL,
  color varchar(16) NOT NULL DEFAULT '#64748b',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT tags_name_not_blank CHECK (length(btrim(name)) > 0),
  CONSTRAINT tags_color_hex CHECK (color ~ '^#[0-9a-fA-F]{6}$')
);
CREATE UNIQUE INDEX tags_owner_name_uidx ON tags (owner_id, lower(name));
CREATE TRIGGER tags_set_updated_at BEFORE UPDATE ON tags FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE note_tags (
  note_id uuid NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
  tag_id uuid NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (note_id, tag_id)
);
CREATE INDEX note_tags_tag_idx ON note_tags (tag_id);

CREATE TABLE attachments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  note_id uuid NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
  uploaded_by uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  file_key text NOT NULL UNIQUE,
  file_name text NOT NULL,
  mime_type varchar(160) NOT NULL,
  size_bytes bigint NOT NULL,
  sha256 char(64) NOT NULL,
  kind attachment_kind NOT NULL DEFAULT 'FILE',
  status attachment_status NOT NULL DEFAULT 'PENDING',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  CONSTRAINT attachments_size_nonnegative CHECK (size_bytes >= 0)
);
CREATE INDEX attachments_note_idx ON attachments (note_id) WHERE deleted_at IS NULL;
CREATE INDEX attachments_uploaded_by_idx ON attachments (uploaded_by);
CREATE TRIGGER attachments_set_updated_at BEFORE UPDATE ON attachments FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ---------- Calendars & events ----------
CREATE TABLE calendars (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name varchar(160) NOT NULL,
  color varchar(16) NOT NULL DEFAULT '#3b82f6',
  timezone varchar(64) NOT NULL DEFAULT 'Asia/Ho_Chi_Minh',
  default_visibility calendar_privacy NOT NULL DEFAULT 'FULL_DETAILS',
  is_default boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  CONSTRAINT calendars_name_not_blank CHECK (length(btrim(name)) > 0)
);
CREATE INDEX calendars_owner_idx ON calendars (owner_id) WHERE deleted_at IS NULL;
CREATE UNIQUE INDEX calendars_default_uidx ON calendars (owner_id) WHERE is_default AND deleted_at IS NULL;
CREATE TRIGGER calendars_set_updated_at BEFORE UPDATE ON calendars FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  calendar_id uuid NOT NULL REFERENCES calendars(id) ON DELETE CASCADE,
  created_by uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title varchar(300) NOT NULL,
  description text,
  location_text text,
  location_url text,
  meeting_url text,
  color varchar(16),
  is_all_day boolean NOT NULL DEFAULT false,
  start_at timestamptz,
  end_at timestamptz,
  start_date date,
  end_date date,
  timezone varchar(64) NOT NULL,
  rrule text,
  series_id uuid NOT NULL DEFAULT gen_random_uuid(),
  recurrence_dtstart_local timestamp,
  recurrence_tz varchar(64),
  visibility_override event_visibility,
  status event_status NOT NULL DEFAULT 'CONFIRMED',
  deleted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT events_title_not_blank CHECK (length(btrim(title)) > 0),
  CONSTRAINT events_time_shape CHECK (
    (is_all_day AND start_date IS NOT NULL AND end_date IS NOT NULL AND end_date > start_date AND start_at IS NULL AND end_at IS NULL AND recurrence_dtstart_local IS NULL)
    OR (NOT is_all_day AND start_at IS NOT NULL AND end_at IS NOT NULL AND end_at > start_at AND start_date IS NULL AND end_date IS NULL)
  ),
  CONSTRAINT events_recurrence_fields CHECK (
    rrule IS NULL OR (recurrence_dtstart_local IS NOT NULL AND recurrence_tz IS NOT NULL)
  )
);
CREATE INDEX events_calendar_timed_idx ON events (calendar_id, start_at, end_at) WHERE deleted_at IS NULL AND is_all_day = false;
CREATE INDEX events_calendar_allday_idx ON events (calendar_id, start_date, end_date) WHERE deleted_at IS NULL AND is_all_day = true;
CREATE INDEX events_series_idx ON events (series_id);
CREATE INDEX events_created_by_idx ON events (created_by);
CREATE TRIGGER events_set_updated_at BEFORE UPDATE ON events FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE event_exceptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  occurrence_key text NOT NULL,
  occurrence_start_at timestamptz,
  occurrence_start_date date,
  action exception_action NOT NULL,
  title varchar(300),
  description text,
  location_text text,
  location_url text,
  meeting_url text,
  color varchar(16),
  is_all_day boolean,
  start_at timestamptz,
  end_at timestamptz,
  start_date date,
  end_date date,
  visibility_override event_visibility,
  created_by uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT event_exceptions_occurrence_uk UNIQUE (event_id, occurrence_key),
  CONSTRAINT event_exceptions_occurrence_shape CHECK (
    (occurrence_start_at IS NOT NULL AND occurrence_start_date IS NULL) OR (occurrence_start_at IS NULL AND occurrence_start_date IS NOT NULL)
  ),
  CONSTRAINT event_exceptions_override_shape CHECK (start_at IS NULL OR end_at IS NULL OR end_at > start_at),
  CONSTRAINT event_exceptions_date_shape CHECK (start_date IS NULL OR end_date IS NULL OR end_date > start_date)
);
CREATE TRIGGER event_exceptions_set_updated_at BEFORE UPDATE ON event_exceptions FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE event_attendees (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  email citext,
  display_name text,
  response_status rsvp_status NOT NULL DEFAULT 'NEEDS_ACTION',
  is_organizer boolean NOT NULL DEFAULT false,
  responded_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT event_attendees_identity_check CHECK (user_id IS NOT NULL OR email IS NOT NULL)
);
CREATE UNIQUE INDEX event_attendees_event_user_uidx ON event_attendees (event_id, user_id) WHERE user_id IS NOT NULL;
CREATE UNIQUE INDEX event_attendees_event_email_uidx ON event_attendees (event_id, lower(email)) WHERE email IS NOT NULL;
CREATE TRIGGER event_attendees_set_updated_at BEFORE UPDATE ON event_attendees FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE note_event_links (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  note_id uuid NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
  event_id uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  created_by uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT note_event_links_uk UNIQUE (note_id, event_id)
);
CREATE INDEX note_event_links_event_idx ON note_event_links (event_id);

-- ---------- Comments & mentions (note or event) ----------
CREATE TABLE comments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  note_id uuid REFERENCES notes(id) ON DELETE CASCADE,
  event_id uuid REFERENCES events(id) ON DELETE CASCADE,
  parent_id uuid REFERENCES comments(id) ON DELETE CASCADE,
  author_id uuid REFERENCES users(id) ON DELETE SET NULL,
  guest_name varchar(120),
  guest_token_hash text,
  body text NOT NULL,
  anchor_from int,
  anchor_to int,
  anchor_text text,
  anchor_json jsonb,
  is_resolved boolean NOT NULL DEFAULT false,
  resolved_by uuid REFERENCES users(id) ON DELETE SET NULL,
  resolved_at timestamptz,
  edited_at timestamptz,
  is_hidden boolean NOT NULL DEFAULT false,
  hidden_by uuid REFERENCES users(id) ON DELETE SET NULL,
  hidden_at timestamptz,
  deleted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT comments_target_check CHECK (num_nonnulls(note_id, event_id) = 1),
  CONSTRAINT comments_author_check CHECK (author_id IS NOT NULL OR guest_name IS NOT NULL),
  CONSTRAINT comments_body_not_blank CHECK (length(btrim(body)) > 0),
  CONSTRAINT comments_anchor_check CHECK (anchor_from IS NULL OR anchor_to IS NULL OR anchor_to > anchor_from)
);
CREATE INDEX comments_note_created_idx ON comments (note_id, created_at) WHERE deleted_at IS NULL;
CREATE INDEX comments_event_created_idx ON comments (event_id, created_at) WHERE deleted_at IS NULL;
CREATE INDEX comments_parent_idx ON comments (parent_id);
CREATE INDEX comments_author_idx ON comments (author_id);
CREATE TRIGGER comments_set_updated_at BEFORE UPDATE ON comments FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE mentions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  comment_id uuid NOT NULL REFERENCES comments(id) ON DELETE CASCADE,
  mentioned_user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  notified_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT mentions_comment_user_uk UNIQUE (comment_id, mentioned_user_id)
);
CREATE INDEX mentions_user_created_idx ON mentions (mentioned_user_id, created_at DESC);

CREATE TABLE templates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid REFERENCES users(id) ON DELETE CASCADE,
  name varchar(160) NOT NULL,
  description text,
  category template_category NOT NULL DEFAULT 'CUSTOM',
  content_json jsonb NOT NULL,
  content_text text NOT NULL DEFAULT '',
  is_system boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT templates_owner_system_check CHECK ((is_system = true AND owner_id IS NULL) OR (is_system = false AND owner_id IS NOT NULL))
);
CREATE INDEX templates_category_idx ON templates (category);
CREATE INDEX templates_owner_idx ON templates (owner_id);
CREATE TRIGGER templates_set_updated_at BEFORE UPDATE ON templates FOR EACH ROW EXECUTE FUNCTION set_updated_at();