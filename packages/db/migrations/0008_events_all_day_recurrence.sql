-- ============================================================
-- 0008: Cho phép sự kiện CẢ NGÀY lặp (Phase 2 events)
-- events_time_shape cũ bắt recurrence_dtstart_local IS NULL với mọi event cả ngày,
-- xung đột với events_recurrence_fields (rrule NOT NULL ⇒ recurrence_dtstart_local NOT NULL).
-- Nới lỏng: event cả ngày được phép có recurrence_dtstart_local khi có rrule;
-- event cả ngày KHÔNG lặp vẫn phải có recurrence_dtstart_local IS NULL.
-- ============================================================
ALTER TABLE events DROP CONSTRAINT events_time_shape;
ALTER TABLE events ADD CONSTRAINT events_time_shape CHECK (
  (
    is_all_day
    AND start_date IS NOT NULL
    AND end_date IS NOT NULL
    AND end_date > start_date
    AND start_at IS NULL
    AND end_at IS NULL
    AND (rrule IS NOT NULL OR recurrence_dtstart_local IS NULL)
  )
  OR (
    NOT is_all_day
    AND start_at IS NOT NULL
    AND end_at IS NOT NULL
    AND end_at > start_at
    AND start_date IS NULL
    AND end_date IS NULL
  )
);