-- Scope new jobs from the authenticated upload assignment, never from file/request IDs.
-- Existing jobs have unknown provenance: only an organization-scoped caller may
-- access them until an administrator performs a separately reviewed scope backfill.
BEGIN;
ALTER TABLE public.import_jobs
  ADD COLUMN upload_scope_type varchar(8),
  ADD COLUMN upload_wing_id bigint REFERENCES public.wings(id),
  ADD COLUMN upload_division_id bigint REFERENCES public.divisions(id),
  ADD CONSTRAINT import_job_upload_scope_check CHECK (CASE
    WHEN upload_scope_type IS NULL THEN upload_wing_id IS NULL AND upload_division_id IS NULL
    WHEN upload_scope_type = 'ORG' THEN upload_wing_id IS NULL AND upload_division_id IS NULL
    WHEN upload_scope_type = 'WING' THEN upload_wing_id IS NOT NULL AND upload_division_id IS NULL
    WHEN upload_scope_type = 'DIVISION' THEN upload_wing_id IS NOT NULL AND upload_division_id IS NOT NULL
    ELSE false END);


CREATE FUNCTION app.stamp_import_upload_scope() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, app
AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF ROW(NEW.upload_scope_type, NEW.upload_wing_id, NEW.upload_division_id)
       IS DISTINCT FROM ROW(OLD.upload_scope_type, OLD.upload_wing_id, OLD.upload_division_id) THEN
      RAISE EXCEPTION 'Import upload scope is immutable';
    END IF;
    RETURN NEW;
  END IF;
  SELECT r.max_scope, COALESCE(d.wing_id, s.wing_id), s.division_id
    INTO NEW.upload_scope_type, NEW.upload_wing_id, NEW.upload_division_id
    FROM public.user_role_scopes s
    JOIN public.roles r ON r.id = s.role_id
    JOIN public.users u ON u.id = s.user_id
    LEFT JOIN public.divisions d ON d.id = s.division_id
    WHERE s.id = app.current_role_scope_id() AND s.user_id = app.current_user_id()
      AND s.user_id = NEW.uploaded_by AND s.is_active AND r.is_active AND u.is_active
      AND CURRENT_DATE >= s.valid_from AND (s.valid_to IS NULL OR CURRENT_DATE <= s.valid_to)
      AND r.max_scope IN ('ORG','WING','DIVISION');
  IF NOT FOUND THEN
    RAISE EXCEPTION 'An active organizational upload assignment is required';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION app.stamp_import_upload_scope() FROM PUBLIC;
CREATE TRIGGER stamp_import_upload_scope BEFORE INSERT OR UPDATE ON public.import_jobs
  FOR EACH ROW EXECUTE FUNCTION app.stamp_import_upload_scope();

CREATE FUNCTION app.import_scope_allowed(p_scope text, p_wing bigint, p_division bigint)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public, app
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.user_role_scopes s
    JOIN public.roles r ON r.id = s.role_id
    JOIN public.users u ON u.id = s.user_id
    WHERE s.id = app.current_role_scope_id() AND s.user_id = app.current_user_id()
      AND s.is_active AND r.is_active AND u.is_active
      AND CURRENT_DATE >= s.valid_from AND (s.valid_to IS NULL OR CURRENT_DATE <= s.valid_to)
      AND r.max_scope = 'ORG' AND s.wing_id IS NULL AND s.division_id IS NULL
  ) OR (p_scope = 'WING' AND app.can_access_wing(p_wing))
    OR (p_scope = 'DIVISION' AND app.can_access_division(p_division));
$$;
REVOKE ALL ON FUNCTION app.import_scope_allowed(text,bigint,bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.import_scope_allowed(text,bigint,bigint) TO ssga_app;

-- Restrictive policies intersect every existing uploader/assignee/reviewer policy.
CREATE POLICY import_job_organizational_scope ON public.import_jobs
 AS RESTRICTIVE FOR ALL TO ssga_app
 USING (app.import_scope_allowed(upload_scope_type,upload_wing_id,upload_division_id))
 WITH CHECK (app.import_scope_allowed(upload_scope_type,upload_wing_id,upload_division_id));

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['import_job_sheets',
    'import_job_workflow_events','import_job_progress_events','import_job_assignments',
    'import_job_corrections'] LOOP
    EXECUTE format('CREATE POLICY import_job_organizational_scope ON public.%I
      AS RESTRICTIVE FOR ALL TO ssga_app
      USING (EXISTS (SELECT 1 FROM public.import_jobs j WHERE j.id = import_job_id))
      WITH CHECK (EXISTS (SELECT 1 FROM public.import_jobs j WHERE j.id = import_job_id))', t);
  END LOOP;
END $$;
CREATE POLICY import_job_organizational_scope ON public.import_job_sheet_issues
 AS RESTRICTIVE FOR ALL TO ssga_app
 USING (EXISTS (SELECT 1 FROM public.import_job_sheets s WHERE s.id = import_job_sheet_id))
 WITH CHECK (EXISTS (SELECT 1 FROM public.import_job_sheets s WHERE s.id = import_job_sheet_id));
CREATE POLICY import_job_organizational_scope ON public.staging_payroll_header
 AS RESTRICTIVE FOR ALL TO ssga_app
 USING (import_job_id IS NULL OR EXISTS (SELECT 1 FROM public.import_jobs j WHERE j.id = import_job_id))
 WITH CHECK (import_job_id IS NULL OR EXISTS (SELECT 1 FROM public.import_jobs j WHERE j.id = import_job_id));
CREATE POLICY import_job_organizational_scope ON public.staging_payroll_details
 AS RESTRICTIVE FOR ALL TO ssga_app
 USING (EXISTS (SELECT 1 FROM public.staging_payroll_header h WHERE h.id = header_id))
 WITH CHECK (EXISTS (SELECT 1 FROM public.staging_payroll_header h WHERE h.id = header_id));
INSERT INTO public.schema_migrations(version,name) VALUES(55,'55_import_scope_snapshot');
COMMIT;
