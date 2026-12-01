-- Synthetic database assertions, using the fixture administrator only to inspect outcomes.
DO $$ BEGIN
 IF NOT EXISTS (SELECT 1 FROM public.audit_logs WHERE action='IMPORT_SUBMIT' AND user_id=1
   AND old_values->>'status'='VALIDATED' AND new_values->>'status'='AWAITING_APPROVAL'
   AND old_values->>'actor_role'='PAYROLL_OPERATOR') THEN
   RAISE EXCEPTION 'Missing correctly bound submission audit';
 END IF;
 IF NOT EXISTS (SELECT 1 FROM public.audit_logs WHERE action='IMPORT_APPROVE' AND user_id=2
   AND old_values->>'actor_role'='APPROVING_AUTH') THEN
   RAISE EXCEPTION 'Missing selected approver role in audit';
 END IF;
 IF EXISTS (SELECT 1 FROM public.employee_salary_values WHERE employee_id=1 AND salary_component_id=3)
   OR (SELECT count(*) FROM public.employee_salary_values WHERE employee_id=1 AND salary_component_id=1) <> 1 THEN
   RAISE EXCEPTION 'Invalid or repeated import wrote unintended salary rows';
 END IF;
 IF (SELECT count(*) FROM public.salary_approvals WHERE action='APPROVE') <> 1 THEN
   RAISE EXCEPTION 'Concurrent approval wrote duplicate decisions';
 END IF;
 IF NOT EXISTS (SELECT 1 FROM public.salary_statements
   WHERE (payload->'totals'->>'net')::numeric=1000.45) THEN
   RAISE EXCEPTION 'Statement total does not reconcile';
 END IF;
END $$;
