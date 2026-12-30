-- ============================================================
-- 0010: Cho phép ẩn danh hóa (đưa cột về NULL) trên bảng append-only
-- login_logs / audit_logs để FK ON DELETE SET NULL và worker purge tài khoản hoạt động,
-- trong khi vẫn chặn mọi UPDATE nội dung / DELETE / TRUNCATE khác.
-- ============================================================
CREATE OR REPLACE FUNCTION forbid_mutation() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  v_new jsonb;
  v_old jsonb;
  v_changed text[];
  v_key text;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    v_new := to_jsonb(NEW);
    v_old := to_jsonb(OLD);
    v_changed := ARRAY(
      SELECT k FROM jsonb_object_keys(v_new) AS k
      WHERE (v_new -> k) IS DISTINCT FROM (v_old -> k)
    );
    -- Chỉ chấp nhận UPDATE khi MỌI cột thay đổi đều được đưa về NULL (ẩn danh hóa / FK SET NULL)
    IF cardinality(v_changed) > 0 THEN
      FOREACH v_key IN ARRAY v_changed LOOP
        IF jsonb_typeof(v_new -> v_key) IS DISTINCT FROM 'null' THEN
          RAISE EXCEPTION 'table %.% is append-only (% is not allowed)', TG_TABLE_SCHEMA, TG_TABLE_NAME, TG_OP
            USING ERRCODE = '55000';
        END IF;
      END LOOP;
      RETURN NEW;
    END IF;
  END IF;
  RAISE EXCEPTION 'table %.% is append-only (% is not allowed)', TG_TABLE_SCHEMA, TG_TABLE_NAME, TG_OP
    USING ERRCODE = '55000';
END $$;
