-- Run after fixtures.sql, only in a fresh disposable database.
DO $$ BEGIN
  IF current_database() !~ '^ssga_it_[a-f0-9]{12}$'
     OR EXISTS (SELECT FROM payroll_batches) THEN
    RAISE EXCEPTION 'Payroll proof requires an unused disposable database';
  END IF;
END $$;
BEGIN;
DELETE FROM employee_salary_values;
UPDATE employees SET employee_code='EMP-001',hrms_id='EMP-001',name='Synthetic EMP-001'
 WHERE id=1;
UPDATE employees SET employee_code='EMP-002',hrms_id='EMP-002',name='Synthetic EMP-002',division_id=1
 WHERE id=2;
UPDATE salary_components SET component_code='BASIC_PAY',component_name='Basic pay' WHERE id=1;
UPDATE salary_components SET component_code='DEDUCTION_A',component_name='Deduction A' WHERE id=2;
UPDATE salary_components SET component_code='ALLOWANCE',component_name='Allowance' WHERE id=3;
INSERT INTO salary_components(id,component_code,component_name,category,calculation_type,display_order)
 VALUES(4,'DEDUCTION_B','Deduction B','DEDUCTION','FIXED',4);
INSERT INTO employee_salary_values(employee_id,salary_component_id,amount,effective_from,effective_to,source)
 VALUES(1,1,40000,'2026-01-01','2026-10-31','MANUAL'),
       (1,1,43000,'2026-11-01',NULL,'MANUAL'),
       (1,3,5000,'2026-01-01',NULL,'MANUAL'),
       (1,2,2000,'2026-01-01',NULL,'MANUAL'),
       (1,4,1000,'2026-01-01',NULL,'MANUAL'),
       (2,1,25000.50,'2026-01-01',NULL,'MANUAL'),
       (2,3,2500.25,'2026-01-01',NULL,'MANUAL'),
       (2,2,1250.40,'2026-01-01',NULL,'MANUAL'),
       (2,4,500.10,'2026-01-01',NULL,'MANUAL'),
       (3,1,999999,'2026-01-01',NULL,'MANUAL'),
       (1,3,999999,'2027-01-01',NULL,'MANUAL');
INSERT INTO payroll_periods(id,organization_id,period_year,period_month,period_start,period_end)
 VALUES(2,1,2026,11,'2026-11-01','2026-11-30'),
       (3,1,2026,12,'2026-12-01','2026-12-31');
-- Existing self-service accounts remain bound to employees 1 and 2.
INSERT INTO user_role_scopes(id,user_id,role_id,division_id,valid_from)
 VALUES(9,1,2,1,'2020-01-01');
COMMIT;
