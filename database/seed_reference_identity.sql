-- Identity rows needed by migrations 41, 48 and 49 but absent from
-- seed_reference_data.sql. They match the current installed reference set and
-- replace the same rows that the destructive 19_clean_slate script created,
-- without its truncation or demo accounts. Idempotent.

BEGIN;

INSERT INTO public.roles (code, name, max_scope, is_system) VALUES
    ('SYS_ADMIN', 'System Administrator',    'ORG',      false),
    ('DIV_ADMIN', 'Division Administrator',  'DIVISION', false),
    ('EMPLOYEE',  'Employee Self-Service',   'SELF',     false)
ON CONFLICT (code) DO NOTHING;

INSERT INTO public.permissions (code, module, description) VALUES
    ('system.admin',      'SYSTEM',  'Full system access'),
    ('import.manage',     'PAYROLL', 'Upload and process salary imports'),
    ('assignment.manage', 'PAYROLL', 'Assign import jobs to users')
ON CONFLICT (code) DO NOTHING;

COMMIT;
