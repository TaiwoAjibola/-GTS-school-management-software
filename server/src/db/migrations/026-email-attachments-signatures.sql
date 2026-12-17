-- ============================================================
-- SAMS - Feature: Email document attachments & document signatures
-- ============================================================

-- Documents attached to an email process. Every recipient of the
-- process receives these files as email attachments.
CREATE TABLE IF NOT EXISTS email_process_attachments (
  id SERIAL PRIMARY KEY,
  process_id INTEGER NOT NULL REFERENCES email_processes(id) ON DELETE CASCADE,
  filename TEXT NOT NULL,
  storage_path TEXT NOT NULL,
  public_url TEXT,
  mime_type TEXT,
  size_bytes INTEGER,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_email_process_attachments_process
  ON email_process_attachments(process_id);

-- Signatories used when generating official documents (e.g. the
-- admission letter PDF). The image is a transparent PNG/JPG/WebP
-- stamped onto the generated PDF; name/title are the typed fallback.
CREATE TABLE IF NOT EXISTS document_signatures (
  id SERIAL PRIMARY KEY,
  role_key TEXT NOT NULL UNIQUE,
  signatory_name TEXT NOT NULL,
  title TEXT NOT NULL,
  image_url TEXT,
  storage_path TEXT,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Seed the two signatories currently printed on the GTS admission letter.
-- The default images were extracted from the original signed admission letter
-- and are served from /uploads/signatures (admin can replace them in the UI).
INSERT INTO document_signatures (role_key, signatory_name, title, image_url, sort_order)
VALUES
  ('president', 'Pastor Tony Okoroh', 'President', '/uploads/signatures/president-signature.png', 1),
  ('rector', 'Joel Uzamere', 'Rector', '/uploads/signatures/rector-signature.png', 2)
ON CONFLICT (role_key) DO NOTHING;
