-- Independent repair for databases without migration 56's temporary-ID allocator.
-- Does not install scope/version guards or alter existing jobs and employee rows.
BEGIN;
CREATE OR REPLACE FUNCTION app.allocate_import_temp_hrms() RETURNS text
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, app AS $$
DECLARE candidate text; sequence_value bigint;
BEGIN
  IF app.current_user_id() IS NULL OR app.current_role_scope_id() IS NULL THEN
    RAISE EXCEPTION 'Authenticated assignment required';
  END IF;
  PERFORM pg_advisory_xact_lock(735144,56);
  LOOP
    sequence_value := nextval('public.employee_temp_hrms_seq');
    IF sequence_value > 9999 THEN RAISE EXCEPTION 'Temporary HRMS identity range exhausted'; END IF;
    candidate := 'T-' || lpad(sequence_value::text,4,'0');
    IF NOT EXISTS (SELECT 1 FROM public.employees WHERE hrms_id=candidate OR employee_code=candidate) THEN
      RETURN candidate;
    END IF;
  END LOOP;
END; $$;
REVOKE ALL ON FUNCTION app.allocate_import_temp_hrms() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.allocate_import_temp_hrms() TO ssga_app;
INSERT INTO public.schema_migrations(version,name)
VALUES (58,'58_import_temp_hrms_allocator') ON CONFLICT (version) DO NOTHING;
COMMIT;
