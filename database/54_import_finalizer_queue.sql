-- ============================================================================
-- 54_import_finalizer_queue.sql
-- The approver could see an approved import job (migration 40) but the finance
-- finalizer holding payroll.finalize could not: the API returned 404 because
-- RLS hid the row. Mirror the approver policies for payroll.finalize so a
-- different user can open and commit an approved job.
-- Idempotent: safe to re-run.
-- ============================================================================

BEGIN;

DROP POLICY IF EXISTS import_jobs_finalizer_select_v54 ON public.import_jobs;
CREATE POLICY import_jobs_finalizer_select_v54
    ON public.import_jobs FOR SELECT TO ssga_app
    USING (
        app.has_active_permission('payroll.finalize')
        AND status IN ('APPROVED', 'IMPORTING', 'IMPORTED', 'PARTIALLY_IMPORTED', 'FAILED')
    );

DROP POLICY IF EXISTS import_jobs_finalizer_update_v54 ON public.import_jobs;
CREATE POLICY import_jobs_finalizer_update_v54
    ON public.import_jobs FOR UPDATE TO ssga_app
    USING (
        app.has_active_permission('payroll.finalize')
        AND status IN ('APPROVED', 'IMPORTING', 'IMPORTED', 'PARTIALLY_IMPORTED', 'FAILED')
    )
    WITH CHECK (app.has_active_permission('payroll.finalize'));

DROP POLICY IF EXISTS import_job_sheets_finalizer_select_v54
    ON public.import_job_sheets;
CREATE POLICY import_job_sheets_finalizer_select_v54
    ON public.import_job_sheets FOR SELECT TO ssga_app
    USING (
        app.has_active_permission('payroll.finalize')
        AND EXISTS (
            SELECT 1 FROM public.import_jobs j
            WHERE j.id = import_job_id
              AND j.status IN ('APPROVED', 'IMPORTING', 'IMPORTED', 'PARTIALLY_IMPORTED', 'FAILED')
        )
    );

-- analyze() upserts sheets with INSERT .. ON CONFLICT, which checks INSERT too.
DROP POLICY IF EXISTS import_job_sheets_approver_insert_v54
    ON public.import_job_sheets;
CREATE POLICY import_job_sheets_approver_insert_v54
    ON public.import_job_sheets FOR INSERT TO ssga_app
    WITH CHECK (
        app.has_active_permission('payroll.approve')
        AND EXISTS (
            SELECT 1 FROM public.import_jobs j
            WHERE j.id = import_job_id
              AND j.status IN ('AWAITING_APPROVAL', 'APPROVED', 'IMPORTING', 'IMPORTED', 'PARTIALLY_IMPORTED', 'FAILED')
        )
    );

DROP POLICY IF EXISTS import_job_sheets_finalizer_insert_v54
    ON public.import_job_sheets;
CREATE POLICY import_job_sheets_finalizer_insert_v54
    ON public.import_job_sheets FOR INSERT TO ssga_app
    WITH CHECK (
        app.has_active_permission('payroll.finalize')
        AND EXISTS (
            SELECT 1 FROM public.import_jobs j
            WHERE j.id = import_job_id
              AND j.status IN ('APPROVED', 'IMPORTING', 'IMPORTED', 'PARTIALLY_IMPORTED', 'FAILED')
        )
    );

DROP POLICY IF EXISTS import_job_sheets_finalizer_update_v54
    ON public.import_job_sheets;
CREATE POLICY import_job_sheets_finalizer_update_v54
    ON public.import_job_sheets FOR UPDATE TO ssga_app
    USING (
        app.has_active_permission('payroll.finalize')
        AND EXISTS (
            SELECT 1 FROM public.import_jobs j
            WHERE j.id = import_job_id
              AND j.status IN ('APPROVED', 'IMPORTING', 'IMPORTED', 'PARTIALLY_IMPORTED', 'FAILED')
        )
    )
    WITH CHECK (app.has_active_permission('payroll.finalize'));

DROP POLICY IF EXISTS import_job_assignments_finalizer_select_v54
    ON public.import_job_assignments;
CREATE POLICY import_job_assignments_finalizer_select_v54
    ON public.import_job_assignments FOR SELECT TO ssga_app
    USING (
        app.has_active_permission('payroll.finalize')
        AND EXISTS (
            SELECT 1 FROM public.import_jobs j
            WHERE j.id = import_job_id
              AND j.status IN ('APPROVED', 'IMPORTING', 'IMPORTED', 'PARTIALLY_IMPORTED', 'FAILED')
        )
    );

DROP POLICY IF EXISTS import_job_workflow_events_finalizer_select_v54
    ON public.import_job_workflow_events;
CREATE POLICY import_job_workflow_events_finalizer_select_v54
    ON public.import_job_workflow_events FOR SELECT TO ssga_app
    USING (
        app.has_active_permission('payroll.finalize')
        AND EXISTS (
            SELECT 1 FROM public.import_jobs j
            WHERE j.id = import_job_id
              AND j.status IN ('APPROVED', 'IMPORTING', 'IMPORTED', 'PARTIALLY_IMPORTED', 'FAILED')
        )
    );

DROP POLICY IF EXISTS import_job_workflow_events_finalizer_insert_v54
    ON public.import_job_workflow_events;
CREATE POLICY import_job_workflow_events_finalizer_insert_v54
    ON public.import_job_workflow_events FOR INSERT TO ssga_app
    WITH CHECK (
        actor_user_id = app.current_user_id()
        AND app.has_active_permission('payroll.finalize')
    );

DROP POLICY IF EXISTS import_job_progress_events_finalizer_select_v54
    ON public.import_job_progress_events;
CREATE POLICY import_job_progress_events_finalizer_select_v54
    ON public.import_job_progress_events FOR SELECT TO ssga_app
    USING (
        app.has_active_permission('payroll.finalize')
        AND EXISTS (
            SELECT 1 FROM public.import_jobs j
            WHERE j.id = import_job_id
              AND j.status IN ('APPROVED', 'IMPORTING', 'IMPORTED', 'PARTIALLY_IMPORTED', 'FAILED')
        )
    );

DROP POLICY IF EXISTS import_job_progress_events_finalizer_insert_v54
    ON public.import_job_progress_events;
CREATE POLICY import_job_progress_events_finalizer_insert_v54
    ON public.import_job_progress_events FOR INSERT TO ssga_app
    WITH CHECK (
        actor_user_id = app.current_user_id()
        AND app.has_active_permission('payroll.finalize')
    );

INSERT INTO public.schema_migrations (version, name)
VALUES (54, '54_import_finalizer_queue')
ON CONFLICT (version) DO NOTHING;

COMMIT;
