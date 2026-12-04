-- Add request attribution without trusting caller-supplied forwarding headers.
BEGIN;
CREATE OR REPLACE FUNCTION app.capture_audit_request() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, app AS $$
BEGIN
    IF NEW.ip_address IS NULL THEN
        NEW.ip_address := nullif(current_setting('app.client_ip', true), '')::inet;
    END IF;
    IF NEW.request_id IS NULL THEN
        NEW.request_id := nullif(current_setting('app.request_id', true), '')::uuid;
    END IF;
    RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION app.capture_audit_request() FROM PUBLIC;
DROP TRIGGER IF EXISTS capture_audit_request ON public.audit_logs;
CREATE TRIGGER capture_audit_request BEFORE INSERT ON public.audit_logs
FOR EACH ROW EXECUTE FUNCTION app.capture_audit_request();
INSERT INTO public.schema_migrations(version, name)
VALUES (60, '60_audit_request_context') ON CONFLICT (version) DO NOTHING;
COMMIT;
