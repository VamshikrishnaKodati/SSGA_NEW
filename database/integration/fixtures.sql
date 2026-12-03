-- Synthetic data only. Run solely in a newly created ssga_it_* database.
DO $$ BEGIN
  IF current_database() !~ '^ssga_it_[a-f0-9]{12}$' THEN
    RAISE EXCEPTION 'Integration fixture refuses this database';
  END IF;
  IF EXISTS (SELECT FROM public.users) OR EXISTS (SELECT FROM public.employees) THEN
    RAISE EXCEPTION 'Integration fixture requires empty tables';
  END IF;
END $$;
BEGIN;
INSERT INTO organizations(id,name,code) VALUES(1,'Synthetic Test Organization','IT');
INSERT INTO wings(id,organization_id,name,code)
 SELECT n,1,'Synthetic Wing '||n,'IT-W'||n FROM generate_series(1,6) n;
INSERT INTO divisions(id,wing_id,name,code)
 SELECT n,1+(n-1)%6,'Synthetic Division '||n,'IT-D'||n FROM generate_series(1,50) n;
INSERT INTO employees(id,employee_code,hrms_id,division_id,name,date_of_joining)
 SELECT n,'IT-E'||n,'IT-H'||n,n,'Synthetic Employee '||n,'2020-01-01'
 FROM generate_series(1,50) n;
INSERT INTO salary_components(id,component_code,component_name,category,calculation_type,display_order)
 VALUES (1,'BASIC','Basic pay','EARNING','FIXED',1),
        (2,'OTHER','Other deduction','DEDUCTION','FIXED',2),
        (3,'BONUS','Synthetic bonus','EARNING','FIXED',3);
INSERT INTO employee_salary_values(employee_id,salary_component_id,amount,effective_from,source)
 SELECT n,c,CASE c WHEN 1 THEN 1000.10 ELSE 100.05 END,'2026-01-01','MANUAL'
 FROM generate_series(1,50) n CROSS JOIN generate_series(1,2) c
 WHERE n <> 1 OR c <> 1;
INSERT INTO payroll_periods(id,organization_id,period_year,period_month,period_start,period_end)
 VALUES(1,1,2026,10,'2026-10-01','2026-10-31');
INSERT INTO roles(id,code,name,max_scope) VALUES
 (1,'PAYROLL_OPERATOR','Salary / Payroll Operator','DIVISION'),
 (2,'APPROVING_AUTH','Approving Authority','DIVISION'),
 (3,'FINANCE_FINALIZER','Finance Finalizer','DIVISION'),
 (4,'EMPLOYEE_SELF','Employee','SELF'),
 (5,'WING_ADMIN','Wing Administrator','WING'),
 (6,'IT_OWN_ONLY_ORG','Synthetic own-only organization role','ORG');
INSERT INTO permissions(code,module)
 SELECT DISTINCT code,'INTEGRATION' FROM unnest(ARRAY[
  'employee.view','salary.view','salary.prepare','division.view',
  'payroll.view','payroll.prepare','payroll.verify','payroll.submit',
  'payroll.approve','payroll.finalize','import.manage','import.validate',
  'statement.view','statement.download','statement.generate','statement.reissue',
  'payslip.view_self','report.view','export.download'
 ]) code;
INSERT INTO role_permissions(role_id,permission_id)
 SELECT r.id,p.id FROM roles r CROSS JOIN permissions p WHERE
 (r.id=1 AND p.code=ANY(ARRAY['employee.view','salary.view','salary.prepare','division.view',
 'payroll.view','payroll.prepare','payroll.verify','payroll.submit','import.manage','import.validate',
 'statement.view','statement.download','report.view','export.download'])) OR
 (r.id=2 AND p.code=ANY(ARRAY['employee.view','division.view','payroll.view','payroll.approve',
 'statement.view','report.view'])) OR
 (r.id=3 AND p.code=ANY(ARRAY['employee.view','division.view','payroll.view','payroll.finalize',
 'statement.view','statement.download','statement.generate','statement.reissue','report.view'])) OR
 (r.id IN (4,6) AND p.code='payslip.view_self') OR
 (r.id=5 AND p.code=ANY(ARRAY['employee.view','division.view','report.view','export.download']));
INSERT INTO users(id,username,display_name,password_hash,employee_id)
 VALUES
 (1,'it_maker','Synthetic Maker','{bcrypt}'||crypt('IntegrationOnly!2026',gen_salt('bf')),NULL),
 (2,'it_checker','Synthetic Checker','{bcrypt}'||crypt('IntegrationOnly!2026',gen_salt('bf')),NULL),
 (3,'it_finalizer','Synthetic Finalizer','{bcrypt}'||crypt('IntegrationOnly!2026',gen_salt('bf')),NULL),
 (4,'it_other','Synthetic Other Division','{bcrypt}'||crypt('IntegrationOnly!2026',gen_salt('bf')),NULL),
 (5,'it_employee','Synthetic Self','{bcrypt}'||crypt('IntegrationOnly!2026',gen_salt('bf')),1),
 (6,'it_wing','Synthetic Wing Administrator','{bcrypt}'||crypt('IntegrationOnly!2026',gen_salt('bf')),NULL),
 (7,'it_other_checker','Synthetic Other Checker','{bcrypt}'||crypt('IntegrationOnly!2026',gen_salt('bf')),NULL),
 (8,'it_own_org','Synthetic Own-only Organization','{bcrypt}'||crypt('IntegrationOnly!2026',gen_salt('bf')),2);
INSERT INTO user_role_scopes(id,user_id,role_id,division_id,wing_id,valid_from) VALUES
 (1,1,1,1,NULL,'2020-01-01'),(2,2,2,1,NULL,'2020-01-01'),
 (3,3,3,1,NULL,'2020-01-01'),(4,4,1,2,NULL,'2020-01-01'),
 (5,5,4,NULL,NULL,'2020-01-01'),(6,6,5,NULL,1,'2020-01-01'),
 (7,7,2,2,NULL,'2020-01-01'),(8,8,6,NULL,NULL,'2020-01-01');
SELECT setval(pg_get_serial_sequence('public.employees','id'), (SELECT max(id) FROM public.employees), true);
SELECT setval(pg_get_serial_sequence('public.organizations','id'), (SELECT max(id) FROM public.organizations), true);
SELECT setval(pg_get_serial_sequence('public.wings','id'), (SELECT max(id) FROM public.wings), true);
SELECT setval(pg_get_serial_sequence('public.divisions','id'), (SELECT max(id) FROM public.divisions), true);
SELECT setval(pg_get_serial_sequence('public.salary_components','id'), (SELECT max(id) FROM public.salary_components), true);
SELECT setval(pg_get_serial_sequence('public.payroll_periods','id'), (SELECT max(id) FROM public.payroll_periods), true);
SELECT setval(pg_get_serial_sequence('public.roles','id'), (SELECT max(id) FROM public.roles), true);
SELECT setval(pg_get_serial_sequence('public.users','id'), (SELECT max(id) FROM public.users), true);
SELECT setval(pg_get_serial_sequence('public.user_role_scopes','id'), (SELECT max(id) FROM public.user_role_scopes), true);
COMMIT;
