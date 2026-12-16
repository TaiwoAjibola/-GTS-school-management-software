-- Unified exam attempt support: drafts, resume, and timer for essay/paper MCQ-like flow

ALTER TABLE exam_deliveries ADD COLUMN IF NOT EXISTS started_at TIMESTAMPTZ;
ALTER TABLE exam_deliveries ADD COLUMN IF NOT EXISTS draft_answers JSONB NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE exam_deliveries ADD COLUMN IF NOT EXISTS draft_saved_at TIMESTAMPTZ;

-- Backfill started_at from unlocked_at for existing MCQ attempts
UPDATE exam_deliveries SET started_at = unlocked_at WHERE started_at IS NULL AND unlocked_at IS NOT NULL;

-- Allow in-progress/submitted/auto_submitted/timed_out states (keep legacy 'submitted')
ALTER TABLE exam_submissions ALTER COLUMN status SET DEFAULT 'submitted';
ALTER TABLE exam_submissions DROP CONSTRAINT IF EXISTS exam_submissions_status_check;
ALTER TABLE exam_submissions ADD CONSTRAINT exam_submissions_status_check
  CHECK (status IN ('submitted', 'pending_marking', 'marked', 'in_progress', 'auto_submitted', 'timed_out'));

-- Helpful index for resume lookup
CREATE INDEX IF NOT EXISTS idx_exam_deliveries_exam_student ON exam_deliveries(exam_id, student_id);
