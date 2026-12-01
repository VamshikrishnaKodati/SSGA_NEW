-- Additive import contract v3 gates. Apply after 55; existing jobs require remapping/revalidation.
-- Literals below must match "version" in backend/src/main/resources/import-contract.json.
BEGIN;
ALTER TABLE public.import_mapping_profiles DROP CONSTRAINT import_mapping_profiles_import_type_check;
ALTER TABLE public.import_mapping_profiles ADD CONSTRAINT import_mapping_profiles_import_type_check
 CHECK (import_type IN ('EMPLOYEE_MASTER','EMPLOYEE_MASTER_AND_COMPONENTS','SALARY_ENTITLEMENTS','PAYROLL_HISTORY','SALARY_REVISIONS'));
ALTER TABLE public.import_jobs
 ADD COLUMN data_version bigint NOT NULL DEFAULT 0 CHECK (data_version >= 0),
 ADD COLUMN validated_data_version bigint,
 ADD COLUMN approved_data_version bigint;

CREATE FUNCTION app.import_sheet_version_guard() RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog, public, app AS $$
DECLARE job_id bigint; job_status text;
BEGIN
 job_id := CASE WHEN TG_OP = 'DELETE' THEN OLD.import_job_id ELSE NEW.import_job_id END;
 IF TG_OP = 'UPDATE' THEN
   IF NEW.import_job_id <> OLD.import_job_id THEN RAISE EXCEPTION 'Import worksheet ownership is immutable'; END IF;
   IF ROW(NEW.confirmed_type,NEW.column_mapping,NEW.headers,NEW.header_row_number,NEW.sheet_name,NEW.sheet_index)
      IS NOT DISTINCT FROM ROW(OLD.confirmed_type,OLD.column_mapping,OLD.headers,OLD.header_row_number,OLD.sheet_name,OLD.sheet_index) THEN RETURN NEW; END IF;
 END IF;
 SELECT status INTO job_status FROM public.import_jobs WHERE id=job_id FOR UPDATE;
 IF job_status NOT IN ('UPLOADED','VALIDATING','VALIDATED','HAS_ERRORS','REOPENED') THEN
   RAISE EXCEPTION 'Submitted import content is frozen; reopen and obtain fresh approval';
 END IF;
 UPDATE public.import_jobs SET data_version=data_version+1,validated_data_version=NULL,approved_data_version=NULL WHERE id=job_id;
 IF TG_OP='DELETE' THEN RETURN OLD; ELSE RETURN NEW; END IF;
END; $$;
REVOKE ALL ON FUNCTION app.import_sheet_version_guard() FROM PUBLIC;
CREATE TRIGGER import_sheet_version_guard BEFORE INSERT OR UPDATE OR DELETE ON public.import_job_sheets
 FOR EACH ROW EXECUTE FUNCTION app.import_sheet_version_guard();

CREATE FUNCTION app.import_job_version_guard() RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog, public, app AS $$
BEGIN
 IF ROW(NEW.file_key,NEW.corrected_file_key,NEW.file_sha256) IS DISTINCT FROM ROW(OLD.file_key,OLD.corrected_file_key,OLD.file_sha256) THEN
   IF OLD.status NOT IN ('UPLOADED','VALIDATING','VALIDATED','HAS_ERRORS','REOPENED') THEN RAISE EXCEPTION 'Submitted import file is frozen'; END IF;
   NEW.data_version:=OLD.data_version+1; NEW.validated_data_version:=NULL; NEW.approved_data_version:=NULL;
 END IF;
 IF NEW.status='VALIDATED' AND NOT EXISTS (
   SELECT 1 FROM public.import_job_sheets WHERE import_job_id=NEW.id
    AND COALESCE(confirmed_type,'') NOT IN ('SKIP','REFERENCE_ONLY')
    AND (status<>'VALIDATED' OR (column_mapping->>'contractVersion') IS DISTINCT FROM '3'
      OR (validation_summary->>'validationVersion') IS DISTINCT FROM '3')
 ) THEN NEW.validated_data_version:=NEW.data_version; END IF;
 IF NEW.status='REOPENED' THEN NEW.validated_data_version:=NULL; NEW.approved_data_version:=NULL; END IF;
 IF NEW.status='APPROVED' AND OLD.status IS DISTINCT FROM NEW.status THEN
   IF NEW.validated_data_version IS DISTINCT FROM NEW.data_version THEN RAISE EXCEPTION 'Import validation is stale; revalidate contract v3'; END IF;
   NEW.approved_data_version:=NEW.data_version;
 END IF;
 IF NEW.status='IMPORTING' AND OLD.status='APPROVED' AND
    (NEW.approved_data_version IS DISTINCT FROM NEW.data_version OR NEW.validated_data_version IS DISTINCT FROM NEW.data_version) THEN
   RAISE EXCEPTION 'Import approval is stale';
 END IF;
 RETURN NEW;
END; $$;
REVOKE ALL ON FUNCTION app.import_job_version_guard() FROM PUBLIC;
CREATE TRIGGER import_job_version_guard BEFORE UPDATE ON public.import_jobs
 FOR EACH ROW EXECUTE FUNCTION app.import_job_version_guard();

-- Global allocation is independent of row visibility; never reuse uploaded status text.
CREATE OR REPLACE FUNCTION app.allocate_import_temp_hrms() RETURNS text LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,public,app AS $$
DECLARE candidate text; sequence_value bigint;
BEGIN
 IF app.current_user_id() IS NULL OR app.current_role_scope_id() IS NULL THEN RAISE EXCEPTION 'Authenticated assignment required'; END IF;
 PERFORM pg_advisory_xact_lock(735144,56);
 LOOP
   sequence_value:=nextval('public.employee_temp_hrms_seq');
   IF sequence_value>9999 THEN RAISE EXCEPTION 'Temporary HRMS identity range exhausted'; END IF;
   candidate:='T-'||lpad(sequence_value::text,4,'0');
   IF NOT EXISTS(SELECT 1 FROM public.employees WHERE hrms_id=candidate OR employee_code=candidate) THEN RETURN candidate; END IF;
 END LOOP;
END; $$;
REVOKE ALL ON FUNCTION app.allocate_import_temp_hrms() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.allocate_import_temp_hrms() TO ssga_app;
COMMIT;
