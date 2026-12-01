-- Executed through a real ssga_app connection after the browser workflow.
BEGIN;
SELECT set_config('app.user_id','7',true), set_config('app.active_role_scope_id','7',true);
DO $$
DECLARE t text; leaked boolean;
BEGIN
 IF COALESCE(app.import_scope_allowed(NULL,NULL,NULL),false) THEN
   RAISE EXCEPTION 'Unknown legacy job scope was allowed to a division reviewer';
 END IF;
 IF current_user <> 'ssga_app' THEN RAISE EXCEPTION 'Wrong test connection role'; END IF;
 FOREACH t IN ARRAY ARRAY['import_jobs','import_job_sheets','import_job_sheet_issues',
   'import_job_workflow_events','import_job_progress_events','import_job_assignments',
   'import_job_corrections','staging_payroll_header','staging_payroll_details'] LOOP
   EXECUTE format('SELECT EXISTS(SELECT 1 FROM public.%I)',t) INTO leaked;
   IF leaked THEN RAISE EXCEPTION 'Other-division row visible in %',t; END IF;
 END LOOP;
END $$;
ROLLBACK;
DO $$ BEGIN
 IF app.current_user_id() IS NOT NULL OR app.current_role_scope_id() IS NOT NULL THEN
   RAISE EXCEPTION 'Transaction-local identity leaked after rollback';
 END IF;
END $$;
