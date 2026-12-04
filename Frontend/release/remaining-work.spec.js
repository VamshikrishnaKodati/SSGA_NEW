import { test, expect } from '@playwright/test'
import { createHash } from 'node:crypto'
import { writeFile, mkdir } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
import path from 'node:path'
import { actor, sql, send, json, prepare, approve, entitlementMapping } from '../acceptance/helpers.js'

const evidence = process.env.SSGA_RELEASE_EVIDENCE_DIR
const password = process.env.SSGA_MAKER_PASSWORD
let finalized

async function issuedBatch(browser) {
  if (finalized) return finalized
  const maker = await actor(browser, 'MAKER'), checker = await actor(browser, 'CHECKER'), finalizer = await actor(browser, 'FINALIZER')
  try {
    sql("INSERT INTO employee_salary_values(employee_id,salary_component_id,amount,effective_from,source) VALUES(1,1,1000.10,'2026-01-01','MANUAL')")
    const second = sql("INSERT INTO employees(employee_code,hrms_id,division_id,name,date_of_joining) VALUES('RELEASE-SECOND','RELEASE-SECOND',1,'Synthetic Bulk Employee','2020-01-01') RETURNING id")
    sql(`INSERT INTO employee_salary_values(employee_id,salary_component_id,amount,effective_from,source) VALUES(${second},1,2000,'2026-01-01','MANUAL'),(${second},2,200,'2026-01-01','MANUAL')`)
    const period = Number(sql("INSERT INTO payroll_periods(organization_id,period_year,period_month,period_start,period_end) VALUES(1,2029,1,'2029-01-01','2029-01-31') RETURNING id"))
    const batch = await json(maker.api, 'POST', '/payroll/batches/generate', { periodId: period, divisionId: 1, runType: 'MONTHLY' })
    const id = batch.batchId
    await json(maker.api, 'POST', `/payroll/batches/${id}/verify`)
    await json(maker.api, 'POST', `/payroll/batches/${id}/submit`)
    await json(checker.api, 'POST', `/payroll/batches/${id}/approve`)
    const current = await json(finalizer.api, 'GET', `/payroll/batches/${id}`)
    await json(finalizer.api, 'POST', `/payroll/batches/${id}/finalize`, { confirmed: true, version: current.version })
    await json(finalizer.api, 'POST', `/payroll/batches/${id}/statements`)
    finalized = { period, batch: id }
    return finalized
  } finally { await Promise.all([maker, checker, finalizer].map(a => a.context.close())) }
}

test('revision history exposes recorded values and denies another Division', async ({ browser }) => {
  const maker = await actor(browser, 'MAKER')
  const id = sql("INSERT INTO salary_revision_batches(batch_no,effective_date,reason,maker_id) VALUES('RELEASE-REV','2028-01-01','Synthetic revision',1) RETURNING id")
  sql(`INSERT INTO salary_revisions(revision_batch_id,employee_id,salary_component_id,old_amount,new_amount,effective_from,reason,created_by) VALUES(${id},1,1,900,1000.10,'2028-01-01','Synthetic revision',1)`)
  try {
    const rows = await json(maker.api, 'GET', '/reports/employees/1/revisions')
    expect(rows).toHaveLength(1)
    expect(Number(rows[0].oldAmount)).toBe(900)
    expect(Number(rows[0].newAmount)).toBe(1000.10)
    expect((await maker.api.get('/api/reports/employees/2/revisions')).status()).toBe(404)
    await maker.page.goto('/#/reports')
    await maker.page.getByRole('button', { name: 'Salary history', exact: true }).click()
    await maker.page.getByRole('combobox', { name: 'Employee', exact: true }).selectOption('1')
    await maker.page.getByRole('button', { name: 'View report', exact: true }).click()
    await expect(maker.page.getByRole('cell', { name: 'Synthetic revision', exact: true })).toBeVisible()
  } finally { await maker.context.close() }
})

test('PDF/Excel/CSV reports and all bulk formats reconcile with finalized source', async ({ browser }) => {
  const { period } = await issuedBatch(browser)
  const maker = await actor(browser, 'MAKER')
  await mkdir(evidence, { recursive: true })
  try {
    const divisions = await json(maker.api, 'GET', `/reports/division-summary?periodId=${period}`)
    const organization = await json(maker.api, 'GET', `/reports/payroll-summary?periodId=${period}&status=FINALIZED`)
    expect(divisions.reduce((sum, row) => sum + Math.round(Number(row.net) * 100), 0)).toBe(Math.round(Number(organization.totals.net) * 100))
    for (const scope of ['division', 'wing', 'payroll']) for (const format of ['csv', 'xlsx', 'pdf']) {
      const response = await maker.api.get(`/api/reports/${scope}-summary/export?periodId=${period}&status=FINALIZED&format=${format}`)
      expect(response.status()).toBe(200)
      const body = await response.body()
      expect(body.subarray(0, 2).toString()).toBe(format === 'xlsx' ? 'PK' : format === 'pdf' ? '%P' : 'Wi')
      await writeFile(path.join(evidence, `${scope}-summary.${format}`), body)
    }
    for (const report of ['employees/1/history', 'employees/1/revisions', 'monthly-summary']) for (const format of ['csv', 'xlsx', 'pdf']) {
      const response = await maker.api.get(`/api/reports/${report}/export?format=${format}`)
      expect(response.status(), report + ' ' + format).toBe(200)
      await writeFile(path.join(evidence, report.replaceAll('/', '-') + '.' + format), await response.body())
    }
    for (const format of ['zip', 'pdf', 'xlsx']) {
      const response = await maker.api.get(`/api/statements/bulk?periodId=${period}&format=${format}`)
      expect(response.status()).toBe(200)
      await writeFile(path.join(evidence, `statements.${format}`), await response.body())
    }
    const summary = JSON.parse(execFileSync('python', ['-c',
      "import zipfile,json,sys;from pypdf import PdfReader;from pathlib import Path;p=Path(sys.argv[1]);z=zipfile.ZipFile(p/'statements.zip');print(json.dumps({'zip':len(z.namelist()),'pdf':len(PdfReader(p/'statements.pdf').pages),'xlsx':zipfile.ZipFile(p/'statements.xlsx').testzip()}))", evidence], { encoding: 'utf8' }))
    expect(summary).toEqual({ zip: 2, pdf: 2, xlsx: null })
    expect(Number(sql("SELECT count(*) FROM audit_logs WHERE action='REPORT_EXPORT' AND ip_address IS NOT NULL AND request_id IS NOT NULL"))).toBeGreaterThanOrEqual(9)
    expect((await maker.api.get(`/api/reports/wing-summary/export?format=html`)).status()).toBe(400)
  } finally { await maker.context.close() }
})

test('bulk downloads deny self-only accounts and statement reissue is serialized', async ({ browser }) => {
  const { period } = await issuedBatch(browser)
  const employee = await browser.newContext({ baseURL: 'http://127.0.0.1:18731' })
  const outsider = await browser.newContext({ baseURL: 'http://127.0.0.1:18731' })
  const finalizer = await actor(browser, 'FINALIZER')
  try {
    await json(employee.request, 'POST', '/auth/login', { username: 'it_employee', password })
    expect((await employee.request.get(`/api/statements/bulk?periodId=${period}&format=zip`)).status()).toBe(403)
    await json(outsider.request, 'POST', '/auth/login', { username: 'it_other', password })
    expect((await outsider.request.get(`/api/statements/bulk?periodId=${period}&divisionId=1&format=zip`)).status()).toBe(404)
    const statements = await json(finalizer.api, 'GET', `/statements?periodId=${period}`)
    const id = statements.find(s => s.status === 'ISSUED').id
    const before = await (await finalizer.api.get(`/api/statements/${id}/download`)).body()
    await finalizer.api.get('/api/auth/csrf')
    const responses = await Promise.all([send(finalizer.api, 'POST', `/statements/${id}/reissue`), send(finalizer.api, 'POST', `/statements/${id}/reissue`)])
    expect(responses.map(r => r.status()).sort()).toEqual([200, 409])
    const after = await (await finalizer.api.get(`/api/statements/${id}/download`)).body()
    expect(createHash('sha256').update(after).digest('hex')).toBe(createHash('sha256').update(before).digest('hex'))
    expect(sql(`SELECT count(*) FROM salary_statements WHERE period_id=${period} AND status='ISSUED'`)).toBe('2')
  } finally { await employee.close(); await outsider.close(); await finalizer.context.close() }
})

test('reset is anonymous with CSRF, non-enumerating, expiring and single-use; inactive sessions stop', async ({ browser }) => {
  const api = await browser.newContext({ baseURL: 'http://127.0.0.1:18731' })
  const userId = sql("INSERT INTO users(username,display_name,password_hash) SELECT 'it_reset_release','Synthetic Reset',password_hash FROM users WHERE id=1 RETURNING id")
  sql(`INSERT INTO user_role_scopes(user_id,role_id,division_id,valid_from) VALUES(${userId},1,1,'2020-01-01')`)
  try {
    expect((await send(api.request, 'POST', '/auth/forgot-password', { data: { username: 'does-not-exist-release' } })).status()).toBe(200)
    sql(`UPDATE users SET password_reset_token='expired',password_reset_expires_at=now()-interval '1 minute' WHERE id=${userId}`)
    expect((await send(api.request, 'POST', '/auth/reset-password', { data: { token: 'expired', newPassword: 'ReleaseOnly!2029' } })).status()).toBe(400)
    sql(`UPDATE users SET password_reset_token='release-token',password_reset_expires_at=now()+interval '1 minute' WHERE id=${userId}`)
    expect((await send(api.request, 'POST', '/auth/reset-password', { data: { token: 'release-token', newPassword: 'short' } })).status()).toBe(400)
    const responses = await Promise.all([0, 1].map(() => send(api.request, 'POST', '/auth/reset-password', { data: { token: 'release-token', newPassword: 'ReleaseOnly!2029' } })))
    expect(responses.map(r => r.status()).sort()).toEqual([200, 400])
    sql(`UPDATE users SET locked_until=now()+interval '1 minute' WHERE id=${userId}`)
    expect((await send(api.request, 'POST', '/auth/login', { data: { username: 'it_reset_release', password: 'ReleaseOnly!2029' } })).status()).toBe(401)
    sql(`UPDATE users SET locked_until=NULL WHERE id=${userId}`)
    await json(api.request, 'POST', '/auth/login', { username: 'it_reset_release', password: 'ReleaseOnly!2029' })
    sql(`UPDATE users SET is_active=false WHERE id=${userId}`)
    expect((await api.request.get('/api/auth/me')).status()).toBe(401)
    expect((await api.request.get('/api/employees')).status()).toBe(401)
  } finally { await api.close() }
})

test('concurrent imports commit once per job; frozen mapping and rollback preserve approved data', async ({ browser }) => {
  const maker = await actor(browser, 'MAKER'), checker = await actor(browser, 'CHECKER'), finalizer = await actor(browser, 'FINALIZER')
  try {
    const mapping = { ...entitlementMapping, options: { layout: 'LONG', effectiveFromDefault: '2028-06-01' } }
    const one = await prepare(maker.api, 'release-one', 'HRMS ID,Component Code,Amount\nIT-H1,BONUS,8.25\n', mapping)
    const two = await prepare(maker.api, 'release-two', 'HRMS ID,Component Code,Amount\nIT-H1,BONUS,8.25\n', mapping)
    await approve(maker.api, checker.api, one.id); await approve(maker.api, checker.api, two.id)
    const frozen = await send(maker.api, 'PUT', `/import/jobs/${one.id}/sheets/0/mapping`, { data: mapping })
    expect([403, 409]).toContain(frozen.status())
    await finalizer.api.get('/api/auth/csrf')
    const responses = await Promise.all([one, two].map(job => send(finalizer.api, 'POST', `/import/jobs/${job.id}/finalize`)))
    expect(responses.every(r => [200, 409].includes(r.status()))).toBe(true)
    expect(responses.some(r => r.status() === 200)).toBe(true)
    expect(Number(sql("SELECT count(*) FROM employee_salary_values WHERE employee_id=1 AND salary_component_id=3 AND effective_from='2028-06-01'"))).toBe(1)
    const earning = Number(sql("INSERT INTO salary_components(component_code,component_name,category,calculation_type,display_order) VALUES('REL_ROLL_E','Synthetic Rollback Earning','EARNING','FIXED',90) RETURNING id"))
    const deduction = Number(sql("INSERT INTO salary_components(component_code,component_name,category,calculation_type,display_order) VALUES('REL_ROLL_D','Synthetic Rollback Deduction','DEDUCTION','FIXED',91) RETURNING id"))
    expect(earning).toBeGreaterThan(0)
    const rollback = await prepare(maker.api, 'release-rollback', 'HRMS ID,Component Code,Amount\nIT-H1,REL_ROLL_E,9.25\nIT-H1,REL_ROLL_D,3.25\n', { ...mapping, options: { layout: 'LONG', effectiveFromDefault: '2028-07-01' } })
    expect(rollback.validation.errorRows).toBe(0)
    await approve(maker.api, checker.api, rollback.id)
    sql(`CREATE FUNCTION public.release_fail_import() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.import_job_id=${rollback.id} AND NEW.salary_component_id=${deduction} THEN RAISE EXCEPTION 'synthetic mid-import failure'; END IF; RETURN NEW; END $$; CREATE TRIGGER release_fail_import BEFORE INSERT OR UPDATE ON employee_salary_values FOR EACH ROW EXECUTE FUNCTION public.release_fail_import()`)
    try {
      const response = await send(finalizer.api, 'POST', `/import/jobs/${rollback.id}/finalize`)
      expect(response.status()).toBeGreaterThanOrEqual(400)
      expect(sql(`SELECT count(*) FROM employee_salary_values WHERE import_job_id=${rollback.id}`)).toBe('0')
      expect(sql(`SELECT status FROM import_jobs WHERE id=${rollback.id}`)).toBe('APPROVED')
    } finally { sql('DROP TRIGGER release_fail_import ON employee_salary_values; DROP FUNCTION public.release_fail_import()') }
    await json(finalizer.api, 'POST', `/import/jobs/${rollback.id}/finalize`)
    await json(finalizer.api, 'POST', `/import/jobs/${rollback.id}/finalize`)
    expect(sql(`SELECT count(*) FROM employee_salary_values WHERE import_job_id=${rollback.id}`)).toBe('2')
  } finally {
    sql("UPDATE salary_components SET status='INACTIVE' WHERE component_code IN('REL_ROLL_E','REL_ROLL_D')")
    await Promise.all([maker, checker, finalizer].map(a => a.context.close()))
  }
})

test('data quality reports scoped findings without changing data', async ({ browser }) => {
  const maker = await actor(browser, 'MAKER')
  try {
    const before = sql('SELECT count(*) FROM employee_salary_values')
    const checks = await json(maker.api, 'GET', '/reports/data-quality')
    expect(checks.map(c => c.code)).toContain('PAYROLL_TOTAL_MISMATCH')
    expect(checks.every(c => c.affectedRecords >= 0)).toBe(true)
    expect(sql('SELECT count(*) FROM employee_salary_values')).toBe(before)
    expect(sql("SELECT has_table_privilege('ssga_app','public.audit_logs','UPDATE') OR has_table_privilege('ssga_app','public.audit_logs','DELETE')")).toBe('f')
  } finally { await maker.context.close() }
})

test('permission and assignment revocation apply to an already signed-in user', async ({ browser }) => {
  const role = sql("INSERT INTO roles(code,name,max_scope) VALUES('IT_RELEASE_REVOKE','Synthetic Revoke','DIVISION') RETURNING id")
  const id = sql("INSERT INTO users(username,display_name,password_hash) SELECT 'it_revoke_release','Synthetic Revoke',password_hash FROM users WHERE id=1 RETURNING id")
  sql(`INSERT INTO role_permissions(role_id,permission_id) SELECT ${role},id FROM permissions WHERE code IN('report.view','export.download'); INSERT INTO user_role_scopes(user_id,role_id,division_id,valid_from) VALUES(${id},${role},1,'2020-01-01')`)
  const context = await browser.newContext({ baseURL: 'http://127.0.0.1:18731' })
  try {
    await json(context.request, 'POST', '/auth/login', { username: 'it_revoke_release', password })
    expect((await context.request.get('/api/reports/division-summary')).status()).toBe(200)
    sql(`DELETE FROM role_permissions WHERE role_id=${role} AND permission_id=(SELECT id FROM permissions WHERE code='report.view')`)
    expect((await context.request.get('/api/reports/division-summary')).status()).toBe(403)
    expect((await context.request.get('/api/reports/division-summary.csv')).status()).toBe(403)
    sql(`UPDATE user_role_scopes SET is_active=false WHERE user_id=${id}`)
    expect((await context.request.get('/api/auth/me')).status()).toBe(401)
  } finally { await context.close() }
})
