import { test, expect } from '@playwright/test'
import { execFileSync, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { actor, sql, send, json } from './helpers.js'

const expected = [
  { hrmsId: 'EMP-001', components: { BASIC_PAY: '40000.00', ALLOWANCE: '5000.00', DEDUCTION_A: '2000.00', DEDUCTION_B: '1000.00' }, gross: '45000.00', deductions: '3000.00', net: '42000.00' },
  { hrmsId: 'EMP-002', components: { BASIC_PAY: '25000.50', ALLOWANCE: '2500.25', DEDUCTION_A: '1250.40', DEDUCTION_B: '500.10' }, gross: '27500.75', deductions: '1750.50', net: '25750.25' },
]
const evidenceDir = process.env.SSGA_PAYROLL_EVIDENCE_DIR

// Expected arithmetic uses integer paise independently of the payroll engine.
function paise(value) {
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(String(value))
  expect(match, `Money must have at most two decimal places: ${value}`).toBeTruthy()
  return Number(match[1]) * 100 + Number((match[2] || '').padEnd(2, '0'))
}

async function save(name, value) {
  await mkdir(evidenceDir, { recursive: true })
  await writeFile(path.join(evidenceDir, name), typeof value === 'string' || Buffer.isBuffer(value) ? value : JSON.stringify(value, null, 2))
}

function databaseRows(query) {
  return JSON.parse(sql(`SELECT coalesce(json_agg(row_to_json(r)), '[]') FROM (${query}) r`))
}

async function openBatch(user, id, period = 1) {
  await user.page.goto('/#/payroll')
  await user.page.reload()
  await expect(user.page.locator('#payroll-period-select option', { hasText: '2026' }).first()).toBeAttached()
  await user.page.locator('#payroll-period-select').selectOption(String(period))
  await user.page.locator('#payroll-division-select').selectOption('1')
  await user.page.getByRole('button', { name: 'Load batches', exact: true }).click()
  await user.page.getByRole('row').filter({ has: user.page.getByRole('cell', { name: '#' + id, exact: true }) })
    .getByRole('button', { name: 'Open batch', exact: true }).click()
  await expect(user.page.getByRole('heading', { name: new RegExp(`^Payroll batch #${id} `) })).toBeVisible()
}

function proveCalculation(detail) {
  expect(detail.employeeCount).toBe(2)
  expect(detail.transactions).toHaveLength(2)
  for (const employee of expected) {
    const row = detail.transactions.find(item => item.hrmsId === employee.hrmsId)
    expect(row).toBeTruthy()
    expect(row.lines).toHaveLength(4)
    for (const [code, amount] of Object.entries(employee.components)) {
      expect(paise(row.lines.find(line => line.componentCode === code).amount), `${employee.hrmsId} ${code}`).toBe(paise(amount))
    }
    expect(paise(employee.components.BASIC_PAY) + paise(employee.components.ALLOWANCE)).toBe(paise(employee.gross))
    expect(paise(employee.components.DEDUCTION_A) + paise(employee.components.DEDUCTION_B)).toBe(paise(employee.deductions))
    expect(paise(employee.gross) - paise(employee.deductions)).toBe(paise(employee.net))
    for (const field of ['gross', 'deductions', 'net']) expect(paise(row[field])).toBe(paise(employee[field]))
  }
  for (const [field, amount] of [['grossTotal', '72500.75'], ['deductionTotal', '4750.50'], ['netTotal', '67750.25']]) {
    expect(paise(detail[field]), field).toBe(paise(amount))
  }
  expect(expected.reduce((sum, row) => sum + paise(row.net), 0)).toBe(6775025)
}

async function snapshot(user, id, label) {
  const api = await json(user.api, 'GET', `/payroll/batches/${id}`)
  const batch = databaseRows(`SELECT id,status,version,maker_id,checker_id,submitted_at,finalized_by,finalized_at,gross_total,deduction_total,net_total FROM payroll_batches WHERE id=${id}`)[0]
  const transactions = databaseRows(`SELECT hrms_id_snapshot AS "hrmsId",gross_salary AS gross,total_deductions AS deductions,net_salary AS net,status FROM salary_transactions WHERE payroll_batch_id=${id} ORDER BY hrms_id_snapshot`)
  const components = databaseRows(`SELECT t.hrms_id_snapshot AS "hrmsId",l.component_code_snapshot AS code,l.amount FROM salary_transaction_lines l JOIN salary_transactions t ON t.id=l.salary_transaction_id WHERE t.payroll_batch_id=${id} ORDER BY t.hrms_id_snapshot,l.component_code_snapshot`)
  expect(api.status).toBe(batch.status)
  proveCalculation(api)
  for (const employee of expected) {
    const row = transactions.find(item => item.hrmsId === employee.hrmsId)
    for (const field of ['gross', 'deductions', 'net']) expect(paise(row[field])).toBe(paise(employee[field]))
    for (const [code, amount] of Object.entries(employee.components)) {
      expect(paise(components.find(item => item.hrmsId === employee.hrmsId && item.code === code).amount)).toBe(paise(amount))
    }
  }
  expect(paise(batch.gross_total)).toBe(7250075)
  expect(paise(batch.deduction_total)).toBe(475050)
  expect(paise(batch.net_total)).toBe(6775025)
  await save(label + '.json', { api, batch, transactions, components })
  await openBatch(user, id)
  await expect(user.page.locator('.payroll-batch-detail .status-chip').first()).toHaveText(new RegExp(api.status, 'i'))
  const totals = user.page.locator('.payroll-batch-detail .totals-row').first()
  for (const text of ['72,500.75', '4,750.50', '67,750.25']) await expect(totals).toContainText(text)
  await user.page.screenshot({ path: path.join(evidenceDir, label + '.png'), fullPage: true })
  return api
}

async function loginAs(browser, username) {
  const context = await browser.newContext({ baseURL: 'http://127.0.0.1:18731' })
  await json(context.request, 'POST', '/auth/login', { username, password: process.env.SSGA_MAKER_PASSWORD })
  return { context, api: context.request, page: await context.newPage() }
}

async function release(checker, finalizer, id) {
  await json(checker.api, 'POST', `/payroll/batches/${id}/approve`)
  const detail = await json(finalizer.api, 'GET', `/payroll/batches/${id}/summary`)
  await json(finalizer.api, 'POST', `/payroll/batches/${id}/finalize`, { confirmed: true, version: detail.version })
  return json(finalizer.api, 'POST', `/payroll/batches/${id}/statements`)
}

function pdfText(buffer) {
  return execFileSync('python', ['-c', 'import sys,io; from pypdf import PdfReader; print("\\n".join(p.extract_text() for p in PdfReader(io.BytesIO(sys.stdin.buffer.read())).pages))'], { input: buffer, encoding: 'utf8' })
}

test.beforeAll(async () => {
  if (!evidenceDir) throw new Error('Run python scripts/run-acceptance.py --payroll-only')
  expect(sql('SELECT current_database()')).toBe(process.env.SSGA_INTEGRATION_DB)
  expect(sql(`SELECT DISTINCT datname || '|' || usename FROM pg_stat_activity WHERE application_name='${process.env.SSGA_INTEGRATION_DB}'`))
    .toBe(process.env.SSGA_INTEGRATION_DB + '|ssga_app')
  await save('expected.json', { employees: expected, gross: '72500.75', deductions: '4750.50', net: '67750.25', percentageRounding: 'HALF_UP, whole rupees' })
})

test('CAL-01/04/07 WF-01..08: exact baseline, independent handoffs, rollback, single finalization and private frozen PDFs', async ({ browser }) => {
  test.setTimeout(240000)
  const maker = await actor(browser, 'MAKER')
  const checker = await actor(browser, 'CHECKER')
  const finalizer = await actor(browser, 'FINALIZER')
  const outsider = await loginAs(browser, 'it_other_checker')
  const self1 = await loginAs(browser, 'it_employee')
  const self2 = await loginAs(browser, 'it_own_org')
  let lock
  try {
    await json(maker.api, 'POST', '/auth/active-assignment', { assignmentId: 1 })
    const workbook = new URL('../tests/fixtures/payroll-proof.xlsx', import.meta.url)
    const mapping = JSON.parse(await readFile(new URL('../tests/fixtures/payroll-proof-mapping.json', import.meta.url), 'utf8'))
    const upload = await send(maker.api, 'POST', '/import/jobs/upload', { multipart: { file: {
      name: 'payroll-proof.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: await readFile(workbook),
    } } })
    expect(upload.ok(), await upload.text()).toBe(true)
    const { jobId } = await upload.json()
    await json(maker.api, 'POST', `/import/jobs/${jobId}/analyze`)
    await json(maker.api, 'PUT', `/import/jobs/${jobId}/sheets/0/mapping`, mapping)
    const validation = await json(maker.api, 'POST', `/import/jobs/${jobId}/sheets/0/validate`)
    await save('00-validation.json', validation)
    expect(validation.errorRows, JSON.stringify(validation.issues)).toBe(0)
    expect((await json(maker.api, 'POST', `/import/jobs/${jobId}/submit`)).status).toBe('AWAITING_APPROVAL')
    expect((await json(checker.api, 'POST', `/import/jobs/${jobId}/approve`)).status).toBe('APPROVED')
    const committed = await json(finalizer.api, 'POST', `/import/jobs/${jobId}/finalize`)
    expect(committed.status).toBe('IMPORTED')
    expect(committed.importedRows).toBe(8)
    const imported = databaseRows(`SELECT e.hrms_id,c.component_code,v.amount FROM employee_salary_values v JOIN employees e ON e.id=v.employee_id JOIN salary_components c ON c.id=v.salary_component_id WHERE v.import_job_id=${jobId} ORDER BY e.hrms_id,c.component_code`)
    expect(imported).toHaveLength(8)
    for (const employee of expected) for (const [code, amount] of Object.entries(employee.components)) {
      expect(paise(imported.find(row => row.hrms_id === employee.hrmsId && row.component_code === code).amount)).toBe(paise(amount))
    }
    await finalizer.page.goto(`/#/imports?jobId=${jobId}`)
    await expect(finalizer.page.getByText('Last confirmed status: Import complete', { exact: true })).toBeVisible()
    await finalizer.page.screenshot({ path: path.join(evidenceDir, '00-import-complete.png'), fullPage: true })
    await save('00-import.json', { jobId, validation, committed, imported })
    const generated = await json(maker.api, 'POST', '/payroll/batches/generate', { periodId: 1, divisionId: 1, runType: 'MONTHLY' })
    const id = generated.batchId
    await save('baseline-batch.json', { database: process.env.SSGA_INTEGRATION_DB, batchId: id, period: 'October 2026', divisionId: 1 })
    let detail = await snapshot(maker, id, '01-draft')
    expect(detail.status).toBe('DRAFT')
    expect(sql('SELECT count(*) FROM salary_statements')).toBe('0')
    for (const employee of expected) {
      const row = maker.page.locator('.payroll-transaction-table tbody tr').filter({ hasText: employee.hrmsId })
      for (const field of ['gross', 'deductions', 'net']) await expect(row).toContainText(Number(employee[field]).toLocaleString('en-US', { minimumFractionDigits: 2 }))
      await row.getByRole('button', { name: 'Components', exact: true }).click()
      const drawer = maker.page.getByRole('dialog')
      for (const [code, amount] of Object.entries(employee.components)) {
        const name = { BASIC_PAY: 'Basic pay', ALLOWANCE: 'Allowance', DEDUCTION_A: 'Deduction A', DEDUCTION_B: 'Deduction B' }[code]
        await expect(drawer.getByRole('row').filter({ hasText: name })).toContainText(Number(amount).toLocaleString('en-US', { minimumFractionDigits: 2 }))
      }
      await maker.page.screenshot({ path: path.join(evidenceDir, employee.hrmsId + '-components.png'), fullPage: true })
      await drawer.getByRole('button', { name: 'Close', exact: true }).click()
    }
    for (const row of detail.transactions) for (const line of row.lines) {
      const source = JSON.parse(line.sourceDetails)
      expect(source.kind).toBe('ENTITLEMENT')
      expect(source.importJobId).toBe(jobId)
    }
    const beforeRecalculation = detail.version
    expect(() => sql(`SELECT app.reset_draft_payroll(${id}, ${detail.version}, 'Missing database identity')`)).toThrow(/Only the scoped batch maker/)
    expect((await send(maker.api, 'POST', `/payroll/batches/${id}/recalculate`, { data: { confirmed: false, version: detail.version, reason: 'Unconfirmed' } })).status()).toBe(400)
    sql("UPDATE employee_salary_values SET amount=5100 WHERE employee_id=1 AND salary_component_id=3 AND effective_from='2026-01-01'")
    await maker.page.getByRole('button', { name: 'Recalculate from sources', exact: true }).click()
    await maker.page.locator('#reason-input').fill('Synthetic changed source allowance')
    await maker.page.getByRole('button', { name: 'Confirm recalculation', exact: true }).click()
    await expect(maker.page.getByRole('region', { name: 'Payroll batch summary' })).toContainText('67,850.25')
    detail = await json(maker.api, 'GET', `/payroll/batches/${id}`)
    expect(paise(detail.netTotal)).toBe(6785025)
    expect((await send(maker.api, 'POST', `/payroll/batches/${id}/recalculate`, { data: { confirmed: true, version: beforeRecalculation, reason: 'Stale source review' } })).status()).toBe(409)
    const races = await Promise.all([1, 2].map(() => send(maker.api, 'POST', `/payroll/batches/${id}/recalculate`, { data: { confirmed: true, version: detail.version, reason: 'Synthetic concurrent recalculation' } })))
    expect(races.map(result => result.status()).sort()).toEqual([200, 409])
    detail = await json(maker.api, 'GET', `/payroll/batches/${id}`)
    const retainedIds = detail.transactions.map(row => row.transactionId)
    sql('UPDATE employee_salary_values SET amount=999999 WHERE employee_id=1 AND salary_component_id=2')
    expect((await send(maker.api, 'POST', `/payroll/batches/${id}/recalculate`, { data: { confirmed: true, version: detail.version, reason: 'Synthetic invalid source rollback' } })).status()).toBe(409)
    const unchanged = await json(maker.api, 'GET', `/payroll/batches/${id}`)
    expect(unchanged.version).toBe(detail.version)
    expect(unchanged.transactions.map(row => row.transactionId)).toEqual(retainedIds)
    sql('UPDATE employee_salary_values SET amount=2000 WHERE employee_id=1 AND salary_component_id=2')
    sql("UPDATE employee_salary_values SET amount=5000 WHERE employee_id=1 AND salary_component_id=3 AND effective_from='2026-01-01'")
    for (let repeat = 0; repeat < 2; repeat++) {
      detail = await json(maker.api, 'POST', `/payroll/batches/${id}/recalculate`, { confirmed: true, version: detail.version, reason: 'Synthetic stable source repeat' })
      expect(sql(`SELECT count(*) FROM salary_transaction_lines l JOIN salary_transactions t ON t.id=l.salary_transaction_id WHERE t.payroll_batch_id=${id}`)).toBe('8')
      proveCalculation(await json(maker.api, 'GET', `/payroll/batches/${id}`))
    }
    await save('draft-recalculation.json', { beforeRecalculation, reviewedVersion: detail.version, concurrentStatuses: races.map(result => result.status()), rollbackRetainedIds: retainedIds })
    detail = await json(maker.api, 'GET', `/payroll/batches/${id}`)
    const transaction = detail.transactions.find(row => row.hrmsId === 'EMP-001')
    const correction = { componentId: 3, amount: '5000.00', reason: 'Synthetic repeatability check' }
    for (let i = 0; i < 2; i++) {
      await json(maker.api, 'POST', `/payroll/batches/${id}/transactions/${transaction.transactionId}/correction`, correction)
      proveCalculation(await json(maker.api, 'GET', `/payroll/batches/${id}`))
      expect(sql(`SELECT count(*) FROM salary_transaction_lines l JOIN salary_transactions t ON t.id=l.salary_transaction_id WHERE t.payroll_batch_id=${id}`)).toBe('8')
    }
    expect((await send(maker.api, 'POST', '/payroll/batches/generate', { data: { periodId: 1, divisionId: 1, runType: 'MONTHLY' } })).status()).toBe(409)
    await json(maker.api, 'POST', `/payroll/batches/${id}/verify`)
    expect((await json(maker.api, 'GET', `/payroll/batches/${id}/readiness`)).readyToSubmit).toBe(true)
    await json(maker.api, 'POST', `/payroll/batches/${id}/submit`)
    await snapshot(maker, id, '02-submitted')
    expect(sql(`SELECT count(*) FROM audit_logs WHERE entity_type='PAYROLL_BATCH' AND entity_id='${id}' AND action='PAYROLL_SUBMIT' AND user_id=1 AND occurred_at IS NOT NULL`)).toBe('1')
    await checker.page.goto('/#/approvals')
    const inboxRow = checker.page.getByRole('row').filter({ has: checker.page.getByRole('cell', { name: '#' + id, exact: true }) })
    await expect(inboxRow).toBeVisible()
    await inboxRow.click()
    await expect(checker.page.getByRole('dialog').getByRole('heading', { name: 'Batch #' + id, exact: true })).toBeVisible()
    await expect(checker.page.getByRole('button', { name: 'Approve batch', exact: true })).toBeEnabled()
    const beforeDenial = sql(`SELECT status || '|' || version || '|' || net_total FROM payroll_batches WHERE id=${id}`)
    await json(maker.api, 'POST', '/auth/active-assignment', { assignmentId: 9 })
    for (const api of [maker.api, outsider.api]) expect([403, 404, 409]).toContain((await send(api, 'POST', `/payroll/batches/${id}/approve`)).status())
    expect(sql(`SELECT status || '|' || version || '|' || net_total FROM payroll_batches WHERE id=${id}`)).toBe(beforeDenial)
    await json(maker.api, 'POST', '/auth/active-assignment', { assignmentId: 1 })

    const reason = 'Synthetic rejection: verify allowance against source'
    await json(checker.api, 'POST', `/payroll/batches/${id}/reject`, { reason })
    await snapshot(maker, id, '03-rejected')
    await maker.page.getByRole('button', { name: 'View approval status', exact: true }).click()
    await expect(maker.page.getByRole('region', { name: 'Approval status' })).toContainText(reason)
    for (const amount of ['4999.00', '5000.00']) await json(maker.api, 'POST', `/payroll/batches/${id}/transactions/${transaction.transactionId}/correction`, { ...correction, amount, reason: 'Synthetic corrected source' })
    expect((await send(maker.api, 'POST', `/payroll/batches/${id}/submit`)).status()).toBe(409)
    await json(maker.api, 'POST', `/payroll/batches/${id}/verify`)
    await json(maker.api, 'POST', `/payroll/batches/${id}/submit`)
    await json(checker.api, 'POST', `/payroll/batches/${id}/approve`)
    detail = await snapshot(finalizer, id, '04-approved')
    const history = await json(checker.api, 'GET', `/payroll/batches/${id}/approvals`)
    expect(history.find(row => row.action === 'APPROVE').batchVersion).toBe(detail.version)
    expect(Number(sql(`SELECT batch_version FROM salary_approvals WHERE entity_type='PAYROLL_BATCH' AND entity_id=${id} AND action='APPROVE'`))).toBe(detail.version)
    expect((await send(maker.api, 'POST', `/payroll/batches/${id}/recalculate`, { data: { confirmed: true, version: detail.version, reason: 'Forbidden approved recalculation' } })).status()).toBe(409)
    expect(history.map(row => row.action)).toEqual(['REJECT', 'APPROVE'])
    for (const row of history) {
      expect(row.actedBy).toBe(2)
      expect(row.batchVersion).toBeGreaterThan(0)
      expect(Number.isNaN(Date.parse(row.actedAt))).toBe(false)
    }
    await save('approval-history.json', {
      observedApprovedBatchVersion: detail.version, history,
      limitation: 'This test records the observed version; salary_approvals does not persist the approved batch version.',
    })
    await expect(finalizer.page.getByRole('button', { name: 'Finalize & lock payroll', exact: true })).toBeVisible()
    expect(sql(`SELECT count(*) FROM salary_statements`)).toBe('0')

    // Block audit writes while allowing status reads, then cancel before commit to prove atomic rollback.
    lock = spawn('psql', ['-X', '-w', '-d', process.env.SSGA_TEST_DB_URL, '-c', 'BEGIN; LOCK TABLE audit_logs IN SHARE MODE; SELECT pg_sleep(90); ROLLBACK;'], { stdio: 'ignore', env: { ...process.env, PGAPPNAME: 'payroll-proof-lock' } })
    await expect.poll(() => sql("SELECT count(*) FROM pg_stat_activity WHERE datname=current_database() AND application_name='payroll-proof-lock' AND wait_event='PgSleep'")).toBe('1')
    const pending = send(finalizer.api, 'POST', `/payroll/batches/${id}/finalize`, { data: { confirmed: true, version: detail.version } })
    await expect.poll(() => sql("SELECT count(*) FROM pg_stat_activity WHERE datname=current_database() AND usename='ssga_app' AND wait_event_type='Lock' AND query LIKE '%write_audit_log%'")).toBe('1')
    await openBatch(finalizer, id)
    await expect(finalizer.page.locator('.payroll-batch-detail .status-chip').first()).toHaveText(/approved/i)
    sql("SELECT pg_cancel_backend(pid) FROM pg_stat_activity WHERE datname=current_database() AND usename='ssga_app' AND wait_event_type='Lock' AND query LIKE '%write_audit_log%'")
    expect((await pending).ok()).toBe(false)
    sql("SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname=current_database() AND application_name='payroll-proof-lock'")
    expect(sql(`SELECT status FROM payroll_batches WHERE id=${id}`)).toBe('APPROVED')
    expect(sql(`SELECT count(*) FROM audit_logs WHERE entity_id='${id}' AND action='PAYROLL_FINALIZE'`)).toBe('0')
    expect(sql('SELECT count(*) FROM salary_statements')).toBe('0')
    await save('rollback-proof.json', { batchId: id, status: 'APPROVED', statements: 0, successfulFinalizations: 0 })

    const results = await Promise.all([1, 2].map(() => send(finalizer.api, 'POST', `/payroll/batches/${id}/finalize`, { data: { confirmed: true, version: detail.version } })))
    expect(results.map(row => row.status()).sort()).toEqual([200, 409])
    await snapshot(finalizer, id, '05-finalized')
    expect(sql(`SELECT finalized_by FROM payroll_batches WHERE id=${id} AND finalized_at IS NOT NULL`)).toBe('3')
    expect((await send(maker.api, 'POST', `/payroll/batches/${id}/transactions/${transaction.transactionId}/correction`, { data: correction })).status()).toBe(409)
    expect((await json(finalizer.api, 'POST', `/payroll/batches/${id}/statements`)).generated).toBe(2)
    expect((await json(finalizer.api, 'POST', `/payroll/batches/${id}/statements`)).skipped).toBe(2)
    const statements = await json(finalizer.api, 'GET', '/statements?periodId=1')
    expect(statements).toHaveLength(2)
    const hashes = sql('SELECT id || \'|\' || file_sha256 || \'|\' || payload_sha256 FROM salary_statements WHERE period_id=1 ORDER BY id')
    const downloadedHashes = new Map()
    for (const [index, user] of [self1, self2].entries()) {
      const own = await json(user.api, 'GET', '/statements')
      expect(own.map(row => row.employeeId)).toEqual([index + 1])
      const statement = own[0]
      const other = statements.find(row => row.employeeId !== index + 1)
      for (const suffix of ['', '/download']) expect((await user.api.get(`/api/statements/${other.id}${suffix}`)).status()).toBe(404)
      const payload = (await json(user.api, 'GET', `/statements/${statement.id}`)).payload
      expect(paise(payload.totals.net)).toBe(paise(expected[index].net))
      await user.page.goto('/#/profile')
      const downloadEvent = user.page.waitForEvent('download')
      await user.page.getByRole('button', { name: 'PDF', exact: true }).click()
      await (await downloadEvent).saveAs(path.join(evidenceDir, expected[index].hrmsId + '.pdf'))
      const pdf = await user.api.get(`/api/statements/${statement.id}/download`)
      expect(pdf.status()).toBe(200)
      const buffer = await pdf.body()
      downloadedHashes.set(statement.id, createHash('sha256').update(buffer).digest('hex'))
      const text = pdfText(buffer)
      expect(text).toContain(expected[index].hrmsId)
      expect(text).toMatch(/October\s+2026/i)
      for (const field of ['gross', 'deductions', 'net']) expect(text.replaceAll(',', '')).toContain(expected[index][field])
      await save(expected[index].hrmsId + '-pdf.txt', text)
      await save(expected[index].hrmsId + '-payload.json', payload)
    }
    const november = await json(maker.api, 'POST', '/payroll/batches/generate', { periodId: 2, divisionId: 1, runType: 'MONTHLY' })
    expect(november.employees.find(row => row.hrmsId === 'EMP-001').gross).toBe(48000)
    await save('november-effective-date.json', await json(maker.api, 'GET', `/payroll/batches/${november.batchId}`))
    sql("UPDATE employee_salary_values SET amount=44000 WHERE employee_id=1 AND salary_component_id=1 AND effective_from='2026-11-01'")
    proveCalculation(await json(maker.api, 'GET', `/payroll/batches/${id}`))
    expect(sql('SELECT id || \'|\' || file_sha256 || \'|\' || payload_sha256 FROM salary_statements WHERE period_id=1 ORDER BY id')).toBe(hashes)
    for (const statement of statements) {
      const pdf = await finalizer.api.get(`/api/statements/${statement.id}/download`)
      const buffer = await pdf.body()
      expect(createHash('sha256').update(buffer).digest('hex')).toBe(downloadedHashes.get(statement.id))
      const text = pdfText(buffer)
      expect(text.replaceAll(',', '')).toContain(expected[statement.employeeId - 1].net)
    }
    const audit = databaseRows(`SELECT action,user_id,username,occurred_at,old_values,new_values,reason FROM audit_logs WHERE entity_type='PAYROLL_BATCH' AND entity_id='${id}' ORDER BY id`)
    expect(audit.filter(row => row.action === 'PAYROLL_FINALIZE')).toHaveLength(1)
    expect(audit.filter(row => row.action === 'PAYROLL_SUBMIT')).toHaveLength(2)
    await save('workflow-audit.json', audit)
    await save('released-statements.json', databaseRows('SELECT id,employee_id,period_id,status,version,file_sha256,payload_sha256 FROM salary_statements WHERE period_id=1 ORDER BY employee_id'))
  } finally {
    lock?.kill()
    sql("SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname=current_database() AND application_name='payroll-proof-lock'")
    await Promise.all([maker, checker, finalizer, outsider, self1, self2].map(user => user.context.close()))
  }
})

test('CAL-02/03/05/08: percentage base, configured rounding, missing optional/required inputs and excessive deductions', async ({ browser }) => {
  const maker = await actor(browser, 'MAKER')
  const checker = await actor(browser, 'CHECKER')
  const finalizer = await actor(browser, 'FINALIZER')
  try {
    await json(maker.api, 'POST', '/auth/active-assignment', { assignmentId: 1 })
    sql("INSERT INTO salary_components(id,component_code,component_name,category,calculation_type,rate,base_code,display_order) VALUES(5,'TEN_PERCENT','Synthetic ten percent','EARNING','PERCENTAGE',0.10,'BASIC_PAY',5)")
    sql("UPDATE employees SET basic_pay=CASE id WHEN 1 THEN 40000 WHEN 2 THEN 1000.05 END WHERE id IN(1,2)")
    sql("UPDATE employee_salary_values SET amount=CASE employee_id WHEN 1 THEN 40000 WHEN 2 THEN 1000.05 END WHERE employee_id IN(1,2) AND salary_component_id=1 AND effective_to IS NULL")
    sql("UPDATE employee_salary_values SET effective_to='2026-11-30' WHERE employee_id=2 AND salary_component_id=4")
    let result = await json(maker.api, 'POST', '/payroll/batches/generate', { periodId: 3, divisionId: 1, runType: 'MONTHLY' })
    const id = result.batchId
    const detail = await json(maker.api, 'GET', `/payroll/batches/${id}`)
    const first = detail.transactions.find(row => row.hrmsId === 'EMP-001')
    const second = detail.transactions.find(row => row.hrmsId === 'EMP-002')
    expect(first.lines.find(line => line.componentCode === 'TEN_PERCENT').amount).toBe(4000)
    expect(second.lines.find(line => line.componentCode === 'TEN_PERCENT').amount).toBe(100)
    expect(second.lines.find(line => line.componentCode === 'DEDUCTION_B').amount).toBe(0)
    await save('percentage-and-optional.json', { rounding: '1000.05 * 0.10 = 100.005; HALF_UP to whole rupees = 100.00', detail })
    expect(sql(`SELECT l.amount FROM salary_transaction_lines l JOIN salary_transactions t ON t.id=l.salary_transaction_id WHERE t.payroll_batch_id=${id} AND t.hrms_id_snapshot='EMP-002' AND l.component_code_snapshot='TEN_PERCENT'`)).toBe('100.00')
    await json(maker.api, 'POST', `/payroll/batches/${id}/verify`)
    await json(maker.api, 'POST', `/payroll/batches/${id}/submit`)
    await release(checker, finalizer, id)
    const statements = await json(finalizer.api, 'GET', '/statements?periodId=3')
    const statement = statements.find(row => row.employeeId === 2)
    const pdf = await finalizer.api.get(`/api/statements/${statement.id}/download`)
    const text = pdfText(await pdf.body())
    expect(text).toMatch(/Synthetic ten percent\s+100\.00/)
    await save('rounding.pdf', await pdf.body())
    await save('rounding-pdf.txt', text)
    sql("INSERT INTO payroll_periods(id,organization_id,period_year,period_month,period_start,period_end) VALUES(4,1,2026,9,'2026-09-01','2026-09-30')")
    sql('UPDATE employees SET basic_pay=NULL WHERE id=1')
    result = await send(maker.api, 'POST', '/payroll/batches/generate', { data: { periodId: 4, divisionId: 1, runType: 'MONTHLY' } })
    expect(result.status()).toBe(409)
    const missing = await result.text()
    expect(missing).toContain('EMP-001')
    expect(missing).toContain('basic pay')
    expect(sql('SELECT count(*) FROM payroll_batches WHERE period_id=4')).toBe('0')
    sql('UPDATE employees SET basic_pay=40000 WHERE id=1')
    sql('UPDATE employee_salary_values SET amount=999999 WHERE employee_id=1 AND salary_component_id=2')
    result = await send(maker.api, 'POST', '/payroll/batches/generate', { data: { periodId: 4, divisionId: 1, runType: 'MONTHLY' } })
    expect(result.status()).toBe(409)
    const excess = await result.text()
    expect(excess).toContain('EMP-001')
    expect(excess).toContain('Deductions exceed gross pay')
    expect(sql('SELECT count(*) FROM payroll_batches WHERE period_id=4')).toBe('0')
    expect(sql('SELECT count(*) FROM salary_transactions t LEFT JOIN payroll_batches b ON b.id=t.payroll_batch_id WHERE b.id IS NULL')).toBe('0')
    expect(sql('SELECT count(*) FROM salary_component_rules')).toBe('0')
    await save('validation-policy.json', { missingRequiredBase: missing, excessiveDeductions: excess, missingOptionalFixed: '0.00', thresholdRules: 'Not applicable: no configured threshold/cap rules; SLAB calculation requires explicit imported amounts.' })
  } finally { await Promise.all([maker, checker, finalizer].map(user => user.context.close())) }
})
