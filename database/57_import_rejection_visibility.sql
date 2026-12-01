-- Keep a rejecting checker able to finish and inspect their own decision.
-- Organizational scope remains enforced by migration 55's restrictive policies.
BEGIN;
CREATE OR REPLACE FUNCTION app.has_rejected_import(p_job_id bigint)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public, app
SET row_security = off
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.import_job_workflow_events e
    WHERE e.import_job_id = p_job_id AND e.action = 'REJECT'
      AND e.actor_user_id = app.current_user_id()
  );
$$;
REVOKE ALL ON FUNCTION app.has_rejected_import(bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.has_rejected_import(bigint) TO ssga_app;

DROP POLICY IF EXISTS import_jobs_rejecting_checker_select ON public.import_jobs;
CREATE POLICY import_jobs_rejecting_checker_select ON public.import_jobs
FOR SELECT TO ssga_app
USING (app.has_active_permission('payroll.approve') AND app.has_rejected_import(id));

DROP POLICY IF EXISTS import_job_events_rejecting_checker_select ON public.import_job_workflow_events;
CREATE POLICY import_job_events_rejecting_checker_select ON public.import_job_workflow_events
FOR SELECT TO ssga_app
USING (actor_user_id = app.current_user_id() AND action = 'REJECT'
       AND app.has_active_permission('payroll.approve'));

INSERT INTO public.schema_migrations(version, name)
VALUES (57, '57_import_rejection_visibility') ON CONFLICT (version) DO NOTHING;
COMMIT;
