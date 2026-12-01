-- The clean bootstrap seeds reference data; the synthetic fixtures replace it
-- with their own fixed ids. Run only in a generated disposable database.
DO $$
DECLARE
    targets text;
BEGIN
    IF current_database() !~ '^ssga_it_[a-f0-9]{12}$' THEN
        RAISE EXCEPTION 'Integration reset refuses this database';
    END IF;
    SELECT string_agg(format('%I.%I', schemaname, tablename), ', ')
      INTO targets
      FROM pg_tables
     WHERE schemaname = 'public'
       AND tablename <> 'schema_migrations';
    EXECUTE 'TRUNCATE TABLE ' || targets || ' RESTART IDENTITY CASCADE';
END
$$;
