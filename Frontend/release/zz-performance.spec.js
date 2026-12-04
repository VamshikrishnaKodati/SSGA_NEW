import { test, expect } from '@playwright/test'
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { sql, json } from '../acceptance/helpers.js'

test('4,000 employees across 6 Wings / 50 Divisions: concurrent reads, monthly payroll and bulk PDF', async ({ browser }) => {
  test.setTimeout(1200000)
  // sql() refuses non-disposable database names and non-loopback connections.
  const initialEmployees = Number(sql('SELECT count(*) FROM employees'))
  expect(initialEmployees).toBeGreaterThanOrEqual(50)
  expect(initialEmployees).toBeLessThan(4000)
  sql(`
    INSERT INTO employees(employee_code,hrms_id,division_id,name,date_of_joining)
      SELECT 'LOAD-E'||n,'LOAD-H'||n,1+(n-1)%50,'Synthetic Load Employee '||n,'2020-01-01'
      FROM generate_series(${initialEmployees + 1},4000) n;
    INSERT INTO employee_salary_values(employee_id,salary_component_id,amount,effective_from,source)
      SELECT e.id,c.id,CASE c.id WHEN 1 THEN 1000.10 ELSE 100.05 END,'2026-01-01','MANUAL'
      FROM employees e CROSS JOIN salary_components c WHERE e.employee_code LIKE 'LOAD-E%' AND c.id IN(1,2);
    INSERT INTO roles(code,name,max_scope) VALUES
      ('IT_LOAD_MAKER','Synthetic Load Maker','ORG'),('IT_LOAD_CHECKER','Synthetic Load Checker','ORG'),('IT_LOAD_FINALIZER','Synthetic Load Finalizer','ORG');
    INSERT INTO role_permissions(role_id,permission_id)
      SELECT r.id,p.id FROM roles r CROSS JOIN permissions p WHERE r.code LIKE 'IT_LOAD_%';
    INSERT INTO users(username,display_name,password_hash)
      SELECT v.name,v.name,u.password_hash FROM users u CROSS JOIN (VALUES('it_load_maker'),('it_load_checker'),('it_load_finalizer')) v(name) WHERE u.id=1;
    INSERT INTO user_role_scopes(user_id,role_id,valid_from)
      SELECT u.id,r.id,'2020-01-01' FROM users u JOIN roles r ON upper(u.username)=r.code WHERE r.code LIKE 'IT_LOAD_%';
  `)
  expect(sql('SELECT count(*) FROM employees')).toBe('4000')
  expect(sql('SELECT count(*) FROM wings')).toBe('6')
  expect(sql('SELECT count(*) FROM divisions')).toBe('50')
  const period = Number(sql("INSERT INTO payroll_periods(organization_id,period_year,period_month,period_start,period_end) VALUES(1,2030,1,'2030-01-01','2030-01-31') RETURNING id"))
  const contexts = await Promise.all([0, 1, 2, 3].map(() => browser.newContext({ baseURL: 'http://127.0.0.1:18731' })))
  const results = { employees: 4000, wings: 6, divisions: 50, concurrentSessions: 4, normalResponseTargetMs: 3000, syntheticOnly: true }
  const timed = async (label, operation) => {
    const start = performance.now(); const value = await operation()
    results[label] = Math.round(performance.now() - start); return value
  }
  try {
    await Promise.all(contexts.map((ctx, i) => json(ctx.request, 'POST', '/auth/login', {
      username: ['it_load_maker', 'it_load_checker', 'it_load_finalizer', 'it_load_maker'][i], password: process.env.SSGA_MAKER_PASSWORD,
    })))
    const api = contexts[0].request, checker = contexts[1].request, finalizer = contexts[2].request
    const batches = await timed('monthlyGenerationMs', async () => {
      const all = []
      for (let division = 1; division <= 50; division++) all.push(await json(api, 'POST', '/payroll/batches/generate', { periodId: period, divisionId: division, runType: 'MONTHLY' }))
      return all
    })
    expect(sql(`SELECT count(*) FROM salary_transactions t JOIN payroll_batches b ON b.id=t.payroll_batch_id WHERE b.period_id=${period}`)).toBe('4000')
    await timed('workflowAndIndividualStatementsMs', async () => {
      for (const batch of batches) {
        const id = batch.batchId
        await json(api, 'POST', `/payroll/batches/${id}/verify`)
        await json(api, 'POST', `/payroll/batches/${id}/submit`)
        await json(checker, 'POST', `/payroll/batches/${id}/approve`)
        const reviewed = await json(finalizer, 'GET', `/payroll/batches/${id}`)
        await json(finalizer, 'POST', `/payroll/batches/${id}/finalize`, { confirmed: true, version: reviewed.version })
        await json(finalizer, 'POST', `/payroll/batches/${id}/statements`)
      }
    })
    const timings = []
    const urls = [`/reports/division-summary?periodId=${period}`, `/reports/payroll-summary?periodId=${period}&status=FINALIZED`, '/employees', '/payroll/batches']
    await Promise.all(contexts.map(async context => {
      for (let n = 0; n < 8; n++) {
        const start = performance.now()
        await json(context.request, 'GET', urls[n % urls.length])
        timings.push(performance.now() - start)
      }
    }))
    timings.sort((a, b) => a - b)
    results.readRequests = timings.length
    results.readP50Ms = Math.round(timings[Math.floor(timings.length * .5)])
    results.readP95Ms = Math.round(timings[Math.ceil(timings.length * .95) - 1])
    results.readMaxMs = Math.round(timings.at(-1))
    results.normalResponseTargetMet = results.readP95Ms <= results.normalResponseTargetMs
    const summary = await json(api, 'GET', `/reports/payroll-summary?periodId=${period}&status=FINALIZED`)
    expect(summary.totals.employeeCount).toBe(4000)
    const division = await json(api, 'GET', `/reports/division-summary?periodId=${period}`)
    expect(division.reduce((sum, row) => sum + row.employeeCount, 0)).toBe(4000)
    expect(division.reduce((sum, row) => sum + Math.round(Number(row.net) * 100), 0)).toBe(Math.round(Number(summary.totals.net) * 100))
    const bulk = await timed('bulkZipMs', () => api.get(`/api/statements/bulk?periodId=${period}&format=zip`, { timeout: 180000 }))
    expect(bulk.status()).toBe(200)
    results.bulkBytes = (await bulk.body()).length
    expect(sql(`SELECT count(*) FROM salary_statements WHERE period_id=${period} AND status='ISSUED'`)).toBe('4000')
    results.errors = 0
  } finally {
    await mkdir(process.env.SSGA_RELEASE_EVIDENCE_DIR, { recursive: true })
    await writeFile(path.join(process.env.SSGA_RELEASE_EVIDENCE_DIR, 'performance-4000.json'), JSON.stringify(results, null, 2))
    await Promise.all(contexts.map(ctx => ctx.close()))
  }
})
