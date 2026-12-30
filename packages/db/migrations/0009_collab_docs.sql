-- ============================================================
-- 0009: Realtime collaboration — trạng thái tài liệu Yjs (Hocuspocus) theo note
-- ============================================================
CREATE TABLE note_collab_docs (
  note_id uuid PRIMARY KEY REFERENCES notes(id) ON DELETE CASCADE,
  state bytea NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
