-- 018: who did what, when, and how it ended (src/audit.ts).
--
-- It holds no arguments, names, amounts or tokens: only which tool or background job, for whom,
-- and the result. A company with its own database has its own log there.
CREATE TABLE public.audit_log (
  org_id      text NOT NULL CHECK (org_id <> ''),
  entry_id    uuid NOT NULL DEFAULT gen_random_uuid(),
  at          timestamptz NOT NULL DEFAULT now(),
  -- A user ID, or service:<name> for work with no person behind it.
  actor       text NOT NULL CHECK (actor <> '' AND length(actor) <= 200),
  -- The app the token was issued to, or 'background'.
  app         text NOT NULL CHECK (length(app) <= 500),
  action      text NOT NULL CHECK (length(action) BETWEEN 1 AND 100),
  -- asked: the user was asked to confirm, and nothing was done yet.
  result      text NOT NULL CHECK (result IN ('ok', 'asked', 'refused', 'failed')),
  duration_ms integer CHECK (duration_ms >= 0),
  PRIMARY KEY (org_id, entry_id)
);
COMMENT ON TABLE public.audit_log IS 'Which person or service used which tool, when, and how it ended.';
CREATE INDEX audit_log_by_time ON public.audit_log (org_id, at);

ALTER TABLE public.audit_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_log FORCE ROW LEVEL SECURITY;
CREATE POLICY own_company ON public.audit_log
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- The server can only add lines. It can't read, change or delete them, so somebody who takes over
-- the server can't wipe out their traces. The owner reads the log in the Neon console.
REVOKE ALL ON public.audit_log FROM PUBLIC, sales_connector;
GRANT INSERT ON public.audit_log TO sales_connector;
