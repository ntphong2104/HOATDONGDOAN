-- Migration 017: Google Drive Auto-Archive & Post-Event Final Report Attendance Gate
-- 1) Adds Drive archive metadata to event_proposals and events
-- 2) Adds Final Report submission/approval workflow & official attendance flag to events
-- 3) Grandfathers all existing events created prior to this migration as attendance_finalized = true

-- ─── 1. event_proposals: Google Drive Archive columns ───
ALTER TABLE public.event_proposals
  ADD COLUMN IF NOT EXISTS drive_folder_id TEXT,
  ADD COLUMN IF NOT EXISTS drive_folder_url TEXT,
  ADD COLUMN IF NOT EXISTS archived_plan_url TEXT,
  ADD COLUMN IF NOT EXISTS archived_plan_file_id TEXT,
  ADD COLUMN IF NOT EXISTS drive_archive_status TEXT NOT NULL DEFAULT 'pending',
  ADD COLUMN IF NOT EXISTS drive_archive_error TEXT,
  ADD COLUMN IF NOT EXISTS drive_archived_at TIMESTAMPTZ;

COMMENT ON COLUMN public.event_proposals.drive_folder_id IS 'ID thư mục dự án trên kho Google Drive Đoàn Trường';
COMMENT ON COLUMN public.event_proposals.archived_plan_url IS 'Link bản sao lưu kế hoạch trong kho Drive Đoàn Trường (ưu tiên mở trên web)';
COMMENT ON COLUMN public.event_proposals.drive_archive_status IS 'pending | synced | failed | external | none';

-- ─── 2. events: Drive Archive + Final Report + Official Attendance Gate ───
ALTER TABLE public.events
  ADD COLUMN IF NOT EXISTS drive_folder_id TEXT,
  ADD COLUMN IF NOT EXISTS drive_folder_url TEXT,
  ADD COLUMN IF NOT EXISTS requires_final_report BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS final_report_status TEXT NOT NULL DEFAULT 'pending',
  ADD COLUMN IF NOT EXISTS final_report_url TEXT,
  ADD COLUMN IF NOT EXISTS final_report_archived_url TEXT,
  ADD COLUMN IF NOT EXISTS final_report_archived_file_id TEXT,
  ADD COLUMN IF NOT EXISTS final_report_submitted_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS final_report_submitted_by TEXT,
  ADD COLUMN IF NOT EXISTS final_report_reviewed_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS final_report_reviewed_by TEXT,
  ADD COLUMN IF NOT EXISTS final_report_note TEXT,
  ADD COLUMN IF NOT EXISTS attendance_finalized BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS attendance_finalized_at TIMESTAMPTZ;

-- Grandfather all existing events so historical rankings & student counts remain intact
UPDATE public.events
SET
  requires_final_report = false,
  final_report_status = 'not_required',
  attendance_finalized = true,
  attendance_finalized_at = COALESCE(attendance_finalized_at, created_at, NOW())
WHERE attendance_finalized = true
  AND final_report_status = 'pending';

-- For newly inserted events going forward, default attendance_finalized to false
-- (application layer sets true immediately for Youth Union / ĐTN events)
ALTER TABLE public.events
  ALTER COLUMN attendance_finalized SET DEFAULT false;

CREATE INDEX IF NOT EXISTS idx_events_attendance_finalized
  ON public.events (attendance_finalized);

CREATE INDEX IF NOT EXISTS idx_events_final_report_status
  ON public.events (final_report_status);

CREATE INDEX IF NOT EXISTS idx_event_proposals_drive_archive_status
  ON public.event_proposals (drive_archive_status);
