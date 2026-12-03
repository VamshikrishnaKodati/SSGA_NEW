-- Additive metadata and a scoped reset routine; migration does not rewrite existing payroll or approvals.
BEGIN;
ALTER TABLE public.salary_approvals ADD COLUMN IF NOT EXISTS batch_version bigint
    CHECK (batch_version IS NULL OR batch_version > 0);
ALTER TABLE public.salary_transaction_lines ADD COLUMN IF NOT EXISTS source_details jsonb;
CREATE OR REPLACE FUNCTION app.capture_payroll_review_version()
RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog, public, app, pg_temp
AS $$
BEGIN
    IF NEW.entity_type = 'PAYROLL_BATCH' THEN
        SELECT version INTO NEW.batch_version FROM public.payroll_batches
        WHERE id = NEW.entity_id FOR SHARE;
        IF NEW.batch_version IS NULL THEN
            RAISE EXCEPTION 'Payroll review requires an accessible batch version';
        END IF;
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS trg_capture_payroll_review_version ON public.salary_approvals;
CREATE TRIGGER trg_capture_payroll_review_version BEFORE INSERT ON public.salary_approvals
FOR EACH ROW EXECUTE FUNCTION app.capture_payroll_review_version();
GRANT EXECUTE ON FUNCTION app.capture_payroll_review_version() TO ssga_app;
-- Keep table DELETE privileges closed; reset only the current maker's editable draft.
CREATE OR REPLACE FUNCTION app.reset_draft_payroll(p_batch_id bigint, p_version bigint, p_reason text)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, app, pg_temp
AS $$
DECLARE
    v_batch public.payroll_batches%ROWTYPE;
    v_previous jsonb;
    v_deleted integer;
BEGIN
    SELECT * INTO v_batch FROM public.payroll_batches WHERE id=p_batch_id FOR UPDATE;
    IF NOT FOUND OR app.current_user_id() IS NULL
       OR v_batch.maker_id IS DISTINCT FROM app.current_user_id()
       OR NOT app.can_access_division(v_batch.division_id) THEN
        RAISE EXCEPTION 'Only the scoped batch maker may reset payroll' USING ERRCODE='insufficient_privilege';
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM app.find_assignment_authorities(app.current_user_id(), app.current_role_scope_id())
        WHERE authority='payroll.prepare'
    ) THEN
        RAISE EXCEPTION 'Active payroll.prepare permission is required' USING ERRCODE='insufficient_privilege';
    END IF;
    IF v_batch.status<>'DRAFT' OR v_batch.run_type<>'MONTHLY'
       OR p_version IS NULL OR v_batch.version<>p_version
       OR nullif(btrim(p_reason),'') IS NULL THEN
        RAISE EXCEPTION 'Confirmed current DRAFT monthly version and reason are required' USING ERRCODE='check_violation';
    END IF;
    PERFORM p.id FROM public.payroll_periods p
    JOIN public.divisions d ON d.id=v_batch.division_id
    JOIN public.wings w ON w.id=d.wing_id
    WHERE p.id=v_batch.period_id AND p.organization_id=w.organization_id AND p.status='OPEN'
    FOR SHARE OF p;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'The authorized payroll period must remain OPEN' USING ERRCODE='check_violation';
    END IF;
    IF EXISTS (SELECT FROM public.salary_transactions WHERE payroll_batch_id=p_batch_id
               AND status NOT IN ('CALCULATED','VERIFIED'))
       OR EXISTS (SELECT FROM public.salary_statements s JOIN public.salary_transactions t ON t.id=s.transaction_id
                  WHERE t.payroll_batch_id=p_batch_id) THEN
        RAISE EXCEPTION 'Protected payroll rows cannot be reset' USING ERRCODE='check_violation';
    END IF;
    SELECT jsonb_build_object('batch',to_jsonb(v_batch),'transactions',
        coalesce(jsonb_agg(jsonb_build_object('transaction',to_jsonb(t),'lines',
            (SELECT coalesce(jsonb_agg(to_jsonb(l)), '[]'::jsonb) FROM public.salary_transaction_lines l
             WHERE l.salary_transaction_id=t.id))), '[]'::jsonb)) INTO v_previous
    FROM public.salary_transactions t WHERE t.payroll_batch_id=p_batch_id;
    PERFORM app.write_audit_log('PAYROLL_RECALCULATE_RESET','PAYROLL_BATCH',p_batch_id::varchar,
        v_batch.wing_id,v_batch.division_id,v_previous,NULL::jsonb,p_reason,NULL::uuid);
    DELETE FROM public.salary_transaction_lines l USING public.salary_transactions t
    WHERE l.salary_transaction_id=t.id AND t.payroll_batch_id=p_batch_id;
    DELETE FROM public.salary_transactions WHERE payroll_batch_id=p_batch_id;
    GET DIAGNOSTICS v_deleted = ROW_COUNT;
    RETURN v_deleted;
END;
$$;
REVOKE ALL ON FUNCTION app.reset_draft_payroll(bigint,bigint,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.reset_draft_payroll(bigint,bigint,text) TO ssga_app;

INSERT INTO public.schema_migrations(version, name)
VALUES (59, '59_payroll_review_version_and_sources')
ON CONFLICT (version) DO NOTHING;
COMMIT;
