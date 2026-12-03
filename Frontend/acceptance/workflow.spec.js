import { test, expect } from '@playwright/test'
import { spawn, execFileSync } from 'node:child_process'
import { writeFile, access, readFile } from 'node:fs/promises'
import path from 'node:path'
import { actor, sql, send, json, prepare, approve, openJob, entitlementMapping } from './helpers.js'

test('AUTH-01: all workflow users see their selected role and division', async ({ browser }) => {
  for (const [role, label, code] of [
    ['MAKER', 'Salary / Payroll Operator', 'PAYROLL_OPERATOR'],
    ['CHECKER', 'Approving Authority', 'APPROVING_AUTH'],
    ['FINALIZER', 'Finance Finalizer', 'FINANCE_FINALIZER'],
  ]) {
    const user = await actor(browser, role)
    try {
      expect(user.me.activeAssignment.roleCode).toBe(code)
      expect(user.me.activeAssignment.divisionId).toBe(1)
      await user.page.goto('/')
      await expect(user.page.locator('.shell-role-pill')).toContainText(label)
      await expect(user.page.locator('.shell-role-pill')).toContainText('Synthetic Division 1')
    } finally { await user.context.close() }
  }
})

test('Role dashboards: real import handoff, recorded actor/scope, scoped finalization and direct links', async ({ browser }) => {
  const maker = await actor(browser, 'MAKER')
  const checker = await actor(browser, 'CHECKER')
  const finalizer = await actor(browser, 'FINALIZER')
  const outsider = await browser.newContext({ baseURL: 'http://127.0.0.1:18731' })
  try {
    const job = await prepare(maker.api, 'dashboard-handoff', 'HRMS ID,Component Code,Amount\nIT-H1,BONUS,9.25\n', entitlementMapping)
    expect(job.validation.errorRows).toBe(0)
    const listed = (await json(maker.api, 'GET', '/import/jobs')).find(row => row.jobId === job.id)
    expect(listed.workflow.uploadedByName).toBe('Synthetic Maker')
    expect(listed.workflow.scopeLabel).toBe('Synthetic Wing 1 / Synthetic Division 1')
    await maker.page.goto('/#/dashboard')
    const myJob = maker.page.getByRole('region', { name: 'Dashboard work queue', exact: true }).getByRole('article').filter({ hasText: 'dashboard-handoff.csv' })
    await expect(myJob).toContainText('Ready to submit')
    await expect(maker.page.getByLabel('Dashboard active role and scope')).toContainText('Synthetic Wing 1 / Synthetic Division 1')
    const savedVersion = sql(`SELECT data_version || '|' || validated_data_version FROM import_jobs WHERE id=${job.id}`)
    await myJob.getByRole('button', { name: `Resume job #${job.id}`, exact: true }).click()
    await expect(maker.page.getByRole('heading', { name: 'Review & assign', exact: true })).toBeVisible()
    await expect(maker.page.getByRole('button', { name: 'Submit for approval', exact: true })).toBeEnabled()
    expect(sql(`SELECT data_version || '|' || validated_data_version FROM import_jobs WHERE id=${job.id}`)).toBe(savedVersion)
    await json(maker.api, 'POST', `/import/jobs/${job.id}/submit`)
    await checker.page.goto('/#/dashboard')
    const review = checker.page.getByRole('region', { name: 'Dashboard work queue', exact: true }).getByRole('article').filter({ hasText: 'dashboard-handoff.csv' })
    await expect(review).toContainText('Awaiting approval')
    await expect(review).toContainText('Last: Synthetic Maker')
    await expect(checker.page.getByRole('group', { name: 'Workflow filter' }).getByRole('button', { name: /^Finalization/ })).toHaveCount(0)
    await json(checker.api, 'POST', `/import/jobs/${job.id}/approve`)
    await finalizer.page.goto('/#/dashboard')
    const ready = finalizer.page.getByRole('region', { name: 'Dashboard work queue', exact: true }).getByRole('article').filter({ hasText: 'dashboard-handoff.csv' })
    await expect(ready).toContainText('Approved · Import pending')
    await expect(ready).toContainText('Approved by')
    await expect(ready).toContainText('Synthetic Checker')
    await expect(ready.locator('time')).toBeVisible()
    await ready.getByRole('button', { name: `Import approved data #${job.id}`, exact: true }).click()
    await expect(finalizer.page.getByText(`Loaded import job #${job.id}.`, { exact: true })).toBeVisible()
    await expect(finalizer.page.getByRole('button', { name: 'Import approved data', exact: true })).toBeEnabled()
    await json(outsider.request, 'POST', '/auth/login', { username: 'it_other_checker', password: process.env.SSGA_CHECKER_PASSWORD })
    expect((await json(outsider.request, 'GET', '/import/jobs')).some(row => row.jobId === job.id)).toBe(false)
    expect(sql(`SELECT count(*) FROM employee_salary_values WHERE import_job_id=${job.id}`)).toBe('0')
  } finally { await Promise.all([maker.context.close(), checker.context.close(), finalizer.context.close(), outsider.close()]) }
})

test('SSGA template: preparation checklist, WIDE selection and all three tabs upload unchanged', async ({ browser }, testInfo) => {
  const maker = await actor(browser, 'MAKER')
  try {
    await maker.page.goto('/#/imports')
    const checklist = maker.page.getByRole('region', { name: 'Prepare your workbook' })
    await expect(checklist).toContainText('Employee name is required')
    await expect(checklist).toContainText('default Division')
    await expect(checklist).toContainText('After upload: Map columns and defaults')
    await expect(maker.page.getByText(/Required before upload:/)).toHaveCount(0)
    const downloadEvent = maker.page.waitForEvent('download')
    await maker.page.getByRole('button', { name: 'Download operation template and authorized lookups' }).click()
    const download = await downloadEvent
    const file = testInfo.outputPath('filled-ssga-template.xlsx')
    await download.saveAs(file)
    await expect(maker.page.getByLabel('Workbook layout')).toHaveValue('WIDE')
    await maker.page.getByLabel('Workbook layout').selectOption('AUTO')
    execFileSync('python', ['-c',
      'import sys,openpyxl; w=openpyxl.load_workbook(sys.argv[1]); s=w["Data"]; row={"HRMS ID":"9301","Employee name":"Synthetic Template Employee","Division code or name":"IT-D1","BASIC":42.25}; s.append([row.get(c.value) for c in s[1]]); w.save(sys.argv[1])', file])
    const analyzed = maker.page.waitForResponse(response => /\/api\/import\/jobs\/\d+\/analyze$/.test(response.url()))
    await maker.page.locator('input[type="file"]').setInputFiles(file)
    const analysis = await (await analyzed).json()
    expect(analysis.sheets.map(sheet => [sheet.sheetName, sheet.suggestedType])).toEqual([
      ['Instructions', 'REFERENCE_ONLY'], ['Data', 'EMPLOYEE_MASTER_AND_COMPONENTS'], ['Lookups', 'REFERENCE_ONLY'],
    ])
    expect(analysis.sheets[1].suggestedLayout).toBe('WIDE')
    await expect(maker.page.getByLabel('Sheet type')).toHaveValue('EMPLOYEE_MASTER_AND_COMPONENTS')
    await expect(maker.page.getByRole('combobox', { name: 'Layout', exact: true })).toHaveValue('WIDE')
    await maker.page.getByRole('button', { name: 'Auto-map', exact: true }).click()
    await maker.page.getByLabel('Default effective from (YYYY-MM-DD)').fill('2026-11-01')
    await maker.page.getByRole('button', { name: 'Save all mappings', exact: true }).click()
    await maker.page.getByRole('button', { name: 'Validate all sheets', exact: true }).click()
    await expect(maker.page.getByText('All importable sheets passed validation.', { exact: true })).toBeVisible()
    expect(sql(`SELECT count(*) FROM import_job_sheets WHERE import_job_id=${analysis.jobId} AND confirmed_type='REFERENCE_ONLY'`)).toBe('2')
    expect(sql(`SELECT count(*) FROM employee_salary_values WHERE import_job_id=${analysis.jobId}`)).toBe('0')
    expect(sql("SELECT count(*) FROM employees WHERE hrms_id='9301'")).toBe('0')
  } finally { await maker.context.close() }
})

test('IMP-01/02: employee-only and combined imports commit the intended linked records', async ({ browser }) => {
  const maker = await actor(browser, 'MAKER')
  const checker = await actor(browser, 'CHECKER')
  const finalizer = await actor(browser, 'FINALIZER')
  try {
    const employeeOnly = await prepare(maker.api, 'employee-only',
      'HRMS ID,Employee Name,Division\n9101,Synthetic Registration Only,IT-D1\n', {
        confirmedType: 'EMPLOYEE_MASTER', columnMapping: { hrmsId: 'HRMS ID', employeeName: 'Employee Name', division: 'Division' }, options: {},
      })
    expect(employeeOnly.validation.errorRows, JSON.stringify(employeeOnly.validation.issues)).toBe(0)
    expect(sql("SELECT count(*) FROM employees WHERE hrms_id='9101'")).toBe('0')
    await approve(maker.api, checker.api, employeeOnly.id)
    await json(finalizer.api, 'POST', `/import/jobs/${employeeOnly.id}/finalize`)
    expect(sql("SELECT count(*) FROM employees WHERE hrms_id='9101'")).toBe('1')
    expect(sql(`SELECT count(*) FROM employee_salary_values WHERE import_job_id=${employeeOnly.id}`)).toBe('0')

    for (const layout of ['WIDE', 'LONG']) {
      const hrms = layout === 'WIDE' ? '9102' : '9103'
      const csv = layout === 'WIDE'
        ? `HRMS ID,Employee Name,Division,Basic,Other\n${hrms},Synthetic ${layout},IT-D1,1200.50,100.25\n`
        : `HRMS ID,Employee Name,Division,Component,Amount\n${hrms},Synthetic ${layout},IT-D1,BASIC,1200.50\n${hrms},Synthetic ${layout},IT-D1,OTHER,100.25\n`
      const columns = { hrmsId: 'HRMS ID', employeeName: 'Employee Name', division: 'Division' }
      if (layout === 'WIDE') columns.componentColumns = { BASIC: 'Basic', OTHER: 'Other' }
      else Object.assign(columns, { componentCode: 'Component', amount: 'Amount' })
      const job = await prepare(maker.api, 'registration-' + layout, csv, {
        confirmedType: 'EMPLOYEE_MASTER_AND_COMPONENTS', columnMapping: columns,
        options: { layout, effectiveFromDefault: '2026-11-01' },
      })
      expect(job.validation.errorRows, JSON.stringify(job.validation.issues)).toBe(0)
      expect(sql(`SELECT count(*) FROM employee_salary_values WHERE import_job_id=${job.id}`)).toBe('0')
      await approve(maker.api, checker.api, job.id)
      await json(finalizer.api, 'POST', `/import/jobs/${job.id}/finalize`)
      expect(sql(`SELECT e.hrms_id || '|' || c.component_code || '|' || v.amount FROM employee_salary_values v JOIN employees e ON e.id=v.employee_id JOIN salary_components c ON c.id=v.salary_component_id WHERE v.import_job_id=${job.id} ORDER BY c.component_code`).split(/\r?\n/))
        .toEqual([`${hrms}|BASIC|1200.50`, `${hrms}|OTHER|100.25`])
    }
  } finally { await Promise.all([maker.context.close(), checker.context.close(), finalizer.context.close()]) }
})

test('IMP-05: unique fallback commits; missing, conflicting and duplicate identifiers fail closed', async ({ browser }) => {
  const maker = await actor(browser, 'MAKER')
  const checker = await actor(browser, 'CHECKER')
  const finalizer = await actor(browser, 'FINALIZER')
  try {
    sql("UPDATE employees SET contact_no='9000000051' WHERE hrms_id='9101'")
    const mapping = { ...entitlementMapping, columnMapping: { ...entitlementMapping.columnMapping, contact: 'Phone' } }
    const good = await prepare(maker.api, 'unique-phone', 'HRMS ID,Phone,Component Code,Amount\n,9000000051,BONUS,15.25\n', mapping)
    expect(good.validation.errorRows).toBe(0)
    await approve(maker.api, checker.api, good.id)
    await json(finalizer.api, 'POST', `/import/jobs/${good.id}/finalize`)
    expect(sql(`SELECT e.hrms_id FROM employee_salary_values v JOIN employees e ON e.id=v.employee_id WHERE v.import_job_id=${good.id}`)).toBe('9101')
    sql("UPDATE employees SET contact_no=NULL, contact='9000000052' WHERE hrms_id IN ('9102','9103')")
    for (const [name, hrms, phone, error] of [
      ['missing', '', '', 'EMPLOYEE_IDENTIFIER_REQUIRED'],
      ['ambiguous', '', '9000000052', 'EMPLOYEE_IDENTIFIER_AMBIGUOUS'],
      ['conflicting', '9102', '9000000051', 'EMPLOYEE_IDENTITY_MISMATCH'],
    ]) {
      const job = await prepare(maker.api, name, `HRMS ID,Phone,Component Code,Amount\n${hrms},${phone},BONUS,15.25\n`, mapping)
      expect(job.validation.issues.some(issue => issue.errorCode === error)).toBe(true)
      expect((await send(maker.api, 'POST', `/import/jobs/${job.id}/submit`)).ok()).toBe(false)
      expect(sql(`SELECT count(*) FROM employee_salary_values WHERE import_job_id=${job.id}`)).toBe('0')
    }
  } finally { await Promise.all([maker.context.close(), checker.context.close(), finalizer.context.close()]) }
})

test('APR-03/04 FIN-01: decisions persist actors/times/reasons; approved jobs reopen with correct permissions', async ({ browser }) => {
  const maker = await actor(browser, 'MAKER')
  const checker = await actor(browser, 'CHECKER')
  const finalizer = await actor(browser, 'FINALIZER')
  const outsider = await browser.newContext({ baseURL: 'http://127.0.0.1:18731' })
  try {
    await json(outsider.request, 'POST', '/auth/login', { username: 'it_other_checker', password: process.env.SSGA_CHECKER_PASSWORD })
    const job = await prepare(maker.api, 'review-decisions', 'HRMS ID,Component Code,Amount\n9101,OTHER,21.25\n', entitlementMapping)
    await json(maker.api, 'POST', `/import/jobs/${job.id}/submit`)
    expect((await outsider.request.get(`/api/import/jobs/${job.id}/workflow`)).status()).toBe(404)
    for (const api of [maker.api, outsider.request]) {
      expect([403, 404, 409]).toContain((await send(api, 'POST', `/import/jobs/${job.id}/approve`)).status())
      expect(sql(`SELECT status FROM import_jobs WHERE id=${job.id}`)).toBe('AWAITING_APPROVAL')
    }
    const reason = 'Synthetic acceptance: correct the source amount'
    await json(checker.api, 'POST', `/import/jobs/${job.id}/reject`, { remarks: reason })
    expect((await outsider.request.get(`/api/import/jobs/${job.id}/workflow`)).status()).toBe(404)
    let events = await json(checker.api, 'GET', `/import/jobs/${job.id}/events`)
    const rejected = events.find(event => event.action === 'REJECT')
    expect(rejected.actorUserId).toBe(checker.me.userId)
    expect(Number.isNaN(Date.parse(rejected.createdAt))).toBe(false)
    expect(rejected.details).toContain(reason)
    await openJob(maker.page, job.id)
    await expect(maker.page.getByText('Rejected: ' + reason, { exact: true })).toBeVisible()
    await json(maker.api, 'POST', `/import/jobs/${job.id}/submit`)
    await json(checker.api, 'POST', `/import/jobs/${job.id}/approve`)
    events = await json(checker.api, 'GET', `/import/jobs/${job.id}/events`)
    const approved = events.find(event => event.action === 'APPROVE')
    expect(approved.actorUserId).toBe(checker.me.userId)
    expect(Number.isNaN(Date.parse(approved.createdAt))).toBe(false)
    for (const user of [maker, finalizer]) {
      await openJob(user.page, job.id)
      await expect(user.page.locator('.import-job-badge')).toContainText('Approved')
    }
    await expect(maker.page.getByRole('button', { name: 'Import approved data', exact: true })).toHaveCount(0)
    await expect(finalizer.page.getByRole('button', { name: 'Import approved data', exact: true })).toBeEnabled()
    expect((await send(maker.api, 'POST', `/import/jobs/${job.id}/finalize`)).status()).toBe(403)
    expect(sql(`SELECT status FROM import_jobs WHERE id=${job.id}`)).toBe('APPROVED')
  } finally { await Promise.all([maker.context.close(), checker.context.close(), finalizer.context.close(), outsider.close()]) }
})

test('AUTH-02: an expired browser session returns to sign-in and can reopen its existing import', async ({ browser }) => {
  const maker = await actor(browser, 'MAKER')
  try {
    const job = await prepare(maker.api, 'session-recovery', 'HRMS ID,Component Code,Amount\n9101,OTHER,22.25\n', entitlementMapping)
    await openJob(maker.page, job.id)
    const cookies = await maker.context.cookies()
    const session = cookies.find(cookie => cookie.name === 'JSESSIONID')
    expect(session).toBeTruthy()
    await maker.context.addCookies([{ ...session, expires: Math.floor(Date.now() / 1000) - 1 }])
    await maker.page.reload()
    await expect(maker.page.locator('#username')).toBeVisible()
    expect((await maker.api.get('/api/auth/me')).status()).toBe(401)
    await maker.page.locator('#username').fill(process.env.SSGA_MAKER_USER)
    await maker.page.locator('#password').fill(process.env.SSGA_MAKER_PASSWORD)
    await maker.page.getByRole('button', { name: 'Sign in', exact: true }).click()
    await expect(maker.page.locator('aside.shell-sidebar')).toBeVisible()
    await expect(maker.page).toHaveURL(new RegExp(`#/imports\\?jobId=${job.id}$`))
    await expect(maker.page.getByText(`Loaded import job #${job.id}.`, { exact: true })).toBeVisible()
    expect(sql(`SELECT status FROM import_jobs WHERE id=${job.id}`)).toBe('VALIDATED')
  } finally { await maker.context.close() }
})

test('IMP-03/04 APR-01 UX-02: keyboard mapping on mobile shows actionable errors and ready-to-submit state', async ({ browser }) => {
  const maker = await actor(browser, 'MAKER')
  const checker = await actor(browser, 'CHECKER')
  try {
    await maker.page.setViewportSize({ width: 390, height: 844 })
    await maker.page.goto('/#/imports')
    await maker.page.getByLabel('Workbook layout').selectOption('LONG')
    await maker.page.locator('input[type="file"]').setInputFiles({
      name: 'mobile-invalid.csv', mimeType: 'text/csv',
      buffer: Buffer.from('HRMS ID,Component Code,Amount\n9101,OTHER,invalid\n'),
    })
    await expect(maker.page.getByLabel('Sheet type')).toBeVisible()
    await maker.page.getByLabel('Sheet type').selectOption('SALARY_ENTITLEMENTS')
    const save = maker.page.getByRole('button', { name: 'Save mapping', exact: true })
    await save.focus()
    await maker.page.keyboard.press('Enter')
    await expect(maker.page.getByRole('alert')).toContainText('Map HRMS ID or Employee code')
    await maker.page.getByRole('button', { name: 'Auto-map', exact: true }).click()
    await maker.page.getByLabel('Default effective from (YYYY-MM-DD)').fill('2026-11-01')
    await maker.page.getByRole('button', { name: 'Save all mappings', exact: true }).focus()
    await maker.page.keyboard.press('Enter')
    await expect(maker.page.getByRole('heading', { name: 'Validate mapped data' })).toBeVisible()
    await maker.page.getByRole('button', { name: 'Validate all sheets', exact: true }).focus()
    await maker.page.keyboard.press('Enter')
    await maker.page.getByText(/Validation issues \(/).click()
    await expect(maker.page.locator('.import-sheet-head')).toContainText('mobile-invalid')
    const issue = maker.page.getByRole('row').filter({ hasText: 'INVALID_AMOUNT' })
    await expect(issue).toContainText('2')
    await expect(issue).toContainText('amount')
    const invalidId = Number((await maker.page.locator('.import-job-badge').innerText()).match(/Job #(\d+)/)[1])
    expect(sql(`SELECT count(*) FROM employee_salary_values WHERE import_job_id=${invalidId}`)).toBe('0')
    await expect(maker.page.getByRole('button', { name: /Review$/ })).toBeDisabled()
    expect(await maker.page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)

    await maker.page.goto('/#/imports')
    await maker.page.reload()
    await maker.page.getByLabel('Workbook layout').selectOption('LONG')
    await maker.page.locator('input[type="file"]').setInputFiles({
      name: 'mobile-ready.csv', mimeType: 'text/csv',
      buffer: Buffer.from('HRMS ID,Component Code,Amount,Effective From\n9101,OTHER,25.25,2026-11-01\n'),
    })
    await maker.page.getByLabel('Sheet type').selectOption('SALARY_ENTITLEMENTS')
    await maker.page.getByRole('button', { name: 'Auto-map', exact: true }).click()
    await maker.page.getByRole('button', { name: 'Save all mappings', exact: true }).click()
    await maker.page.getByRole('button', { name: 'Validate all sheets', exact: true }).click()
    await expect(maker.page.getByText('All importable sheets passed validation.')).toBeVisible()
    await maker.page.getByRole('button', { name: /Review$/ }).focus()
    await maker.page.keyboard.press('Enter')
    const id = Number((await maker.page.locator('.import-job-badge').innerText()).match(/Job #(\d+)/)[1])
    await json(maker.api, 'POST', `/import/jobs/${id}/assignments`, { userId: checker.me.userId, assignmentRole: 'APPROVER', divisionId: 1 })
    const assigned = await json(maker.api, 'GET', `/import/jobs/${id}/workflow`)
    expect(assigned.status).toBe('VALIDATED')
    expect(assigned.assignedApprovers).toBe('Synthetic Checker')
    expect(assigned.submittedAt).toBeNull()
    await expect(maker.page.getByText('Ready to submit', { exact: true })).toBeVisible()
    await checker.page.goto('/#/approvals')
    await expect(checker.page.getByRole('heading', { name: 'Import jobs awaiting approval' })).toBeVisible()
    await expect(checker.page.getByText('mobile-ready.csv', { exact: true })).toHaveCount(0)
    expect(sql(`SELECT status FROM import_jobs WHERE id=${id}`)).toBe('VALIDATED')
    const submit = maker.page.getByRole('button', { name: 'Submit for approval', exact: true })
    await submit.focus()
    await maker.page.keyboard.press('Tab')
    await maker.page.keyboard.press('Shift+Tab')
    await expect(submit).toBeFocused()
    await maker.page.keyboard.press('Enter')
    await expect(maker.page.getByRole('dialog', { name: 'Submit for approval?' })).toBeVisible()
    expect(await maker.page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  } finally { await Promise.all([maker.context.close(), checker.context.close()]) }
})

test('UX-01: inbox loading, failure with Retry, and empty states are distinct', async ({ browser }) => {
  const checker = await actor(browser, 'CHECKER')
  let release
  const gate = new Promise(resolve => { release = resolve })
  try {
    await checker.page.route('**/api/import/jobs', async route => { await gate; await route.fulfill({ status: 503, json: { message: 'Synthetic inbox unavailable' } }) })
    await checker.page.goto('/#/approvals')
    const panel = checker.page.locator('section.panel').filter({ has: checker.page.getByRole('heading', { name: 'Import jobs awaiting approval' }) })
    await expect(panel.locator('[aria-busy="true"]')).toBeVisible()
    await expect(panel.getByText('No import jobs awaiting approval', { exact: true })).toHaveCount(0)
    release()
    await expect(panel.getByText('Could not load this view', { exact: true })).toBeVisible()
    await expect(panel.getByText('No import jobs awaiting approval', { exact: true })).toHaveCount(0)
    await checker.page.unroute('**/api/import/jobs')
    await checker.page.route('**/api/import/jobs', route => route.fulfill({ json: [] }))
    await panel.getByRole('button', { name: 'Retry', exact: true }).click()
    await expect(panel.getByText('No import jobs awaiting approval', { exact: true })).toBeVisible()
    await expect(panel.getByRole('button', { name: 'Retry', exact: true })).toHaveCount(0)
  } finally { release(); await checker.context.close() }
})

test('IMP-05: missing allocator is repaired; blank HRMS registrations allocate unique IDs across scopes', async ({ browser }) => {
  const maker = await actor(browser, 'MAKER')
  const checker = await actor(browser, 'CHECKER')
  const finalizer = await actor(browser, 'FINALIZER')
  try {
    sql('DROP FUNCTION app.allocate_import_temp_hrms()')
    sql(await readFile('../database/58_import_temp_hrms_allocator.sql', 'utf8'))
    sql("INSERT INTO employees(employee_code,hrms_id,division_id,name) VALUES ('HIDDEN-TEMP','T-0001',2,'Synthetic hidden temporary employee')")
    sql("SELECT setval('public.employee_temp_hrms_seq',1,false)")
    const job = await prepare(maker.api, 'temporary-identifiers',
      'Employee Code,HRMS ID,Employee Name,Division,Basic\n,,Synthetic Temporary One,IT-D1,120.50\nTEMP-REF,,Synthetic Temporary Two,IT-D1,80.25\n', {
        confirmedType: 'EMPLOYEE_MASTER_AND_COMPONENTS',
        columnMapping: { employeeCode: 'Employee Code', hrmsId: 'HRMS ID', employeeName: 'Employee Name', division: 'Division', componentColumns: { BASIC: 'Basic' } },
        options: { layout: 'WIDE', effectiveFromDefault: '2026-11-01' },
      })
    expect(job.validation.errorRows, JSON.stringify(job.validation.issues)).toBe(0)
    expect(job.validation.tempIdRows).toBe(2)
    expect(sql("SELECT count(*) FROM employees WHERE name IN ('Synthetic Temporary One','Synthetic Temporary Two')")).toBe('0')
    await approve(maker.api, checker.api, job.id)
    await json(finalizer.api, 'POST', `/import/jobs/${job.id}/finalize`)
    expect(sql(`SELECT e.hrms_id || '|' || v.amount FROM employee_salary_values v JOIN employees e ON e.id=v.employee_id WHERE v.import_job_id=${job.id} ORDER BY e.name`).split(/\r?\n/))
      .toEqual(['T-0002|120.50', 'T-0003|80.25'])
    expect(sql("SELECT count(DISTINCT hrms_id) FROM employees WHERE hrms_id IN ('T-0001','T-0002','T-0003')")).toBe('3')
    expect(sql(`SELECT count(*) FROM employee_salary_values WHERE import_job_id=${job.id}`)).toBe('2')
  } finally { await Promise.all([maker.context.close(), checker.context.close(), finalizer.context.close()]) }
})

test('FIN-03: refresh while finalize is blocked, kill/restart backend, then recover without duplicate records', async ({ browser }) => {
  const maker = await actor(browser, 'MAKER')
  const checker = await actor(browser, 'CHECKER')
  let finalizer = await actor(browser, 'FINALIZER')
  let lock
  try {
    const job = await prepare(maker.api, 'restart-recovery', 'HRMS ID,Component Code,Amount\n9101,OTHER,30.25\n', entitlementMapping)
    await approve(maker.api, checker.api, job.id)
    await openJob(finalizer.page, job.id)
    lock = spawn('psql', ['-X', '-w', '-d', process.env.SSGA_TEST_DB_URL, '-c',
      'BEGIN; LOCK TABLE employee_salary_values IN ACCESS EXCLUSIVE MODE; SELECT pg_sleep(90); ROLLBACK;'], { stdio: 'ignore' })
    await expect.poll(() => sql("SELECT count(*) FROM pg_stat_activity WHERE datname=current_database() AND query LIKE 'BEGIN; LOCK TABLE employee_salary_values%' AND wait_event='PgSleep'")).toBe('1')
    const pending = send(finalizer.api, 'POST', `/import/jobs/${job.id}/finalize`, { timeout: 60000 }).catch(error => error)
    await expect.poll(() => sql("SELECT count(*) FROM pg_stat_activity WHERE datname=current_database() AND usename='ssga_app' AND wait_event_type='Lock'")).not.toBe('0')
    await finalizer.page.reload()
    await openJob(finalizer.page, job.id)
    await expect(finalizer.page.locator('.import-job-badge')).toContainText('Approved')
    // The uncommitted IMPORTING transition is invisible; APPROVED is the last confirmed state.
    expect(sql(`SELECT status FROM import_jobs WHERE id=${job.id}`)).toBe('APPROVED')
    const control = process.env.SSGA_TEST_CONTROL_DIR
    expect(control).toBeTruthy()
    await writeFile(path.join(control, 'restart'), '')
    await expect.poll(async () => { try { await access(path.join(control, 'restarted')); return true } catch { return false } }, { timeout: 60000 }).toBe(true)
    await pending
    sql("SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname=current_database() AND query LIKE 'BEGIN; LOCK TABLE employee_salary_values%'")
    expect(sql(`SELECT count(*) FROM employee_salary_values WHERE import_job_id=${job.id}`)).toBe('0')
    expect(sql(`SELECT status FROM import_jobs WHERE id=${job.id}`)).toBe('APPROVED')
    await finalizer.context.close()
    finalizer = await actor(browser, 'FINALIZER')
    await openJob(finalizer.page, job.id)
    await expect(finalizer.page.locator('.import-job-badge')).toContainText('Approved')
    await json(finalizer.api, 'POST', `/import/jobs/${job.id}/finalize`)
    await json(finalizer.api, 'POST', `/import/jobs/${job.id}/finalize`)
    await openJob(finalizer.page, job.id)
    await expect(finalizer.page.locator('.import-job-badge')).toContainText('Imported')
    expect(sql(`SELECT count(*) FROM employee_salary_values WHERE import_job_id=${job.id}`)).toBe('1')
    expect(sql(`SELECT count(*) FROM import_job_workflow_events WHERE import_job_id=${job.id} AND action='FINALIZE'`)).toBe('1')
  } finally {
    lock?.kill()
    sql("SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname=current_database() AND query LIKE 'BEGIN; LOCK TABLE employee_salary_values%'")
    await Promise.all([maker.context.close(), checker.context.close(), finalizer.context.close()])
  }
})
