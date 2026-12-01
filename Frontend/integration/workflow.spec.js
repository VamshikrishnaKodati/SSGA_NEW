import { test, expect } from '@playwright/test'
import { execFileSync } from 'node:child_process'

const PASSWORD = 'IntegrationOnly!2026' // Synthetic accounts exist only in a disposable database.

async function login(browser, username) {
  const context = await browser.newContext()
  const page = await context.newPage()
  await page.goto('/')
  await page.locator('#username').fill(username)
  await page.locator('#password').fill(PASSWORD)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(page.locator('aside.shell-sidebar')).toBeVisible()
  return { context, page, api: context.request }
}

async function send(api, method, url, options = {}) {
  const headers = { ...options.headers }
  if (!['GET', 'HEAD', 'OPTIONS', 'TRACE'].includes(method)) {
    const tokenResponse = await api.get('/api/auth/csrf')
    expect(tokenResponse.ok()).toBeTruthy()
    const csrf = await tokenResponse.json()
    headers[csrf.headerName] = csrf.token
  }
  return api.fetch(url, { ...options, method, headers })
}

async function json(api, method, path, data) {
  const response = await send(api, method, '/api' + path, { data })
  expect(response.ok(), path + ': ' + response.status() + ' ' + await response.text()).toBeTruthy()
  return response.json()
}

async function prepareImport(api, amount, component = 'BASIC') {
  const upload = await send(api, 'POST', '/api/import/jobs/upload', { multipart: { file: {
    name: 'synthetic-entitlements.csv', mimeType: 'text/csv',
    buffer: Buffer.from('HRMS ID,Component Code,Amount,Effective From\nIT-H1,' + component + ',' + amount + ',2026-10-01\n'),
  } } })
  expect(upload.ok(), await upload.text()).toBeTruthy()
  const { jobId } = await upload.json()
  await json(api, 'POST', `/import/jobs/${jobId}/analyze`)
  await json(api, 'PUT', `/import/jobs/${jobId}/sheets/0/mapping`, {
    confirmedType: 'SALARY_ENTITLEMENTS',
    columnMapping: { hrmsId: 'HRMS ID', componentCode: 'Component Code', amount: 'Amount', effectiveFrom: 'Effective From' },
    options: { layout: 'LONG' },
  })
  const validation = await json(api, 'POST', `/import/jobs/${jobId}/sheets/0/validate`)
  return { jobId, validation }
}

async function prepareThroughUI(page) {
  await page.getByRole('navigation', { name: 'Application modules' })
    .getByRole('button', { name: 'Data import', exact: true }).click()
  await page.getByLabel('Workbook layout').selectOption('LONG')
  await page.locator('input[type="file"]').setInputFiles({
    name: 'synthetic-entitlements.csv', mimeType: 'text/csv',
    buffer: Buffer.from('HRMS ID,Component Code,Amount,Effective From\nIT-H1,BASIC,1100.50,2026-10-01\n'),
  })
  const badge = page.locator('.import-job-badge')
  await expect(badge).toContainText('Job #')
  const jobId = Number((await badge.innerText()).match(/Job #(\d+)/)[1])
  await expect(page.getByLabel('Sheet type')).toBeVisible()
  await page.getByLabel('Sheet type').selectOption('SALARY_ENTITLEMENTS')
  await page.getByRole('button', { name: 'Auto-map', exact: true }).click()
  await expect(page.getByText(/Auto-mapped \d+ field/)).toBeVisible()
  await expect(page.getByRole('combobox', { name: 'Map HRMS ID', exact: true })).toHaveValue('HRMS ID')
  await expect(page.getByRole('combobox', { name: 'Map Amount', exact: true })).toHaveValue('Amount')
  await page.getByRole('button', { name: 'Save all mappings', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Validate mapped data' })).toBeVisible()
  await page.getByRole('button', { name: 'Validate all sheets', exact: true }).click()
  await expect(page.getByText('All importable sheets passed validation.')).toBeVisible()
  await page.getByRole('region', { name: 'Import steps' }).getByRole('button', { name: /Review$/ }).click()
  await page.getByRole('button', { name: 'Submit for approval', exact: true }).click()
  await page.getByRole('dialog', { name: 'Submit for approval?' })
    .getByRole('button', { name: 'Submit for approval', exact: true }).click()
  await expect(page.getByText(/Submitted for approval\. Approval required from/)).toBeVisible()
  return jobId
}

test('real application role enforces division and wing scopes', async ({ browser }) => {
  const maker = await login(browser, 'it_maker')
  const other = await login(browser, 'it_other')
  const wing = await login(browser, 'it_wing')
  try {
    const employees = await json(maker.api, 'GET', '/employees')
    expect(employees.map(row => row.id)).toEqual([1])
    expect((await other.api.get('/api/employees/1')).status()).toBe(404)
    const wingEmployees = await json(wing.api, 'GET', '/employees')
    expect(wingEmployees).toHaveLength(9)
    expect(wingEmployees.every(row => row.wingId === 1)).toBeTruthy()
    expect((await wing.api.get('/api/employees/2')).status()).toBe(404)
    const forbidden = await send(other.api, 'POST', '/api/payroll/batches/generate', {
      data: { periodId: 1, divisionId: 1, runType: 'MONTHLY' },
    })
    expect([403, 404]).toContain(forbidden.status())
  } finally {
    await Promise.allSettled([maker.context.close(), other.context.close(), wing.context.close()])
  }
})

test('invalid import is blocked; separate users import, approve payroll and download a frozen PDF', async ({ browser }) => {
  const maker = await login(browser, 'it_maker')
  const checker = await login(browser, 'it_checker')
  const finalizer = await login(browser, 'it_finalizer')
  const other = await login(browser, 'it_other')
  const employee = await login(browser, 'it_employee')
  try {
    const invalid = await prepareImport(maker.api, '-1')
    expect(invalid.validation.errorRows).toBeGreaterThan(0)
    expect((await send(maker.api, 'POST', `/api/import/jobs/${invalid.jobId}/submit`)).ok()).toBeFalsy()
    const jobId = await prepareThroughUI(maker.page)
    expect((await other.api.get(`/api/import/jobs/${jobId}/review-summary`)).ok()).toBeFalsy()
    expect((await send(maker.api, 'POST', `/api/import/jobs/${jobId}/approve`)).status()).toBe(403)
    await checker.page.getByRole('navigation', { name: 'Application modules' })
      .getByRole('button', { name: 'Approval inbox', exact: true }).click()
    const importRow = checker.page.locator('table tbody tr', { hasText: 'synthetic-entitlements.csv' })
    await importRow.getByRole('button', { name: 'Approve', exact: true }).click()
    await expect(importRow).toHaveCount(0)
    expect((await send(checker.api, 'POST', `/api/import/jobs/${jobId}/finalize`)).status()).toBe(403)
    await finalizer.page.getByRole('navigation', { name: 'Application modules' })
      .getByRole('button', { name: 'Data import', exact: true }).click()
    await finalizer.page.getByPlaceholder('Job ID').fill(String(jobId))
    await finalizer.page.getByRole('button', { name: 'Open job', exact: true }).click()
    await finalizer.page.getByRole('button', { name: 'Import approved data', exact: true }).click()
    await finalizer.page.getByRole('dialog', { name: 'Import approved data?' })
      .getByRole('button', { name: 'Import approved data', exact: true }).click()
    await expect(finalizer.page.getByRole('heading', { name: 'Import processing complete', exact: true })).toBeVisible()
    expect((await send(finalizer.api, 'POST', `/api/import/jobs/${jobId}/finalize`)).status()).toBe(200)

    const batch = await json(maker.api, 'POST', '/payroll/batches/generate', {
      periodId: 1, divisionId: 1, runType: 'MONTHLY',
    })
    const batchId = batch.batchId
    expect(batchId).toBeGreaterThan(0)
    expect(batch.periodId).toBe(1)
    expect(batch.employeeCount).toBe(1)
    expect(batch.grossTotal).toBe(1100.50)
    expect(batch.deductionTotal).toBe(100.05)
    expect(batch.netTotal).toBe(1000.45)
    await json(maker.api, 'POST', `/payroll/batches/${batchId}/verify`)
    await json(maker.api, 'POST', `/payroll/batches/${batchId}/submit`)
    expect((await send(maker.api, 'POST', `/api/payroll/batches/${batchId}/approve`)).status()).toBe(403)
    const approvals = await Promise.all([
      send(checker.api, 'POST', `/api/payroll/batches/${batchId}/approve`),
      send(checker.api, 'POST', `/api/payroll/batches/${batchId}/approve`),
    ])
    expect(approvals.map(response => response.status()).sort()).toEqual([200, 409])
    const reviewed = await json(finalizer.api, 'GET', `/payroll/batches/${batchId}/summary`)
    expect((await send(finalizer.api, 'POST', `/api/payroll/batches/${batchId}/finalize`, {
      data: { confirmed: true, version: reviewed.version - 1 },
    })).status()).toBe(409)
    const finalizations = await Promise.all([1, 2].map(() => send(finalizer.api, 'POST',
      `/api/payroll/batches/${batchId}/finalize`, { data: { confirmed: true, version: reviewed.version } },
    )))
    expect(finalizations.map(response => response.status()).sort()).toEqual([200, 409])
    const generation = await json(finalizer.api, 'POST', `/payroll/batches/${batchId}/statements`)
    expect(generation.generated).toBe(1)
    const statements = await json(finalizer.api, 'GET', '/statements?periodId=1')
    expect(statements).toHaveLength(1)
    const statement = statements[0]
    expect((await other.api.get(`/api/statements/${statement.id}/download`)).status()).toBe(404)
    const own = await json(employee.api, 'GET', '/statements')
    expect(own.map(row => row.employeeId)).toEqual([1])
    const pdf = await employee.api.get(`/api/statements/${statement.id}/download`)
    expect(pdf.status()).toBe(200)
    expect((await pdf.body()).subarray(0, 5).toString()).toBe('%PDF-')
    await employee.page.getByRole('navigation', { name: 'Application modules' })
      .getByRole('button', { name: 'My profile', exact: true }).click()
    const downloadEvent = employee.page.waitForEvent('download')
    await employee.page.getByRole('button', { name: 'PDF', exact: true }).click()
    expect((await downloadEvent).suggestedFilename()).toBe(statement.statementNo + '.pdf')
    await employee.page.screenshot({ path: '../.integration.local/employee-review.png', fullPage: true })
    const ownOrg = await login(browser, 'it_own_org')
    try {
      expect(await json(ownOrg.api, 'GET', '/statements')).toEqual([])
      expect((await ownOrg.api.get(`/api/statements/${statement.id}`)).status()).toBe(404)
      expect((await ownOrg.api.get(`/api/statements/${statement.id}/download`)).status()).toBe(404)
    } finally {
      await ownOrg.context.close()
    }
    const detail = await json(finalizer.api, 'GET', `/statements/${statement.id}`)
    expect(detail.payload.totals.net).toBe(1000.45)
    expect(detail.payload.totals.gross).toBe(1100.50)
    expect(detail.payload.period).toMatchObject({ month: 10, year: 2026 })
    const pdfText = execFileSync('python', ['-c',
      'import sys,io; from pypdf import PdfReader; print("\\n".join(p.extract_text() for p in PdfReader(io.BytesIO(sys.stdin.buffer.read())).pages))'],
    { input: await pdf.body(), encoding: 'utf8' })
    expect(pdfText).toContain('Synthetic Employee 1')
    expect(pdfText).toContain('IT-H1')
    expect(pdfText).toMatch(/October\s+2026/i)
    expect((await json(finalizer.api, 'POST', `/payroll/batches/${batchId}/statements`)).skipped).toBe(1)
  } finally {
    await Promise.allSettled([maker.context.close(), checker.context.close(), finalizer.context.close(),
      other.context.close(), employee.context.close()])
  }
})


test('an approver cannot read another division import review or sheet totals', async ({ browser }) => {
  const maker = await login(browser, 'it_maker')
  const outsider = await login(browser, 'it_other_checker')
  try {
    const { jobId, validation } = await prepareImport(maker.api, '5.00', 'BONUS')
    expect(validation.errorRows).toBe(0)
    await json(maker.api, 'POST', `/import/jobs/${jobId}/submit`)
    const review = await outsider.api.get(`/api/import/jobs/${jobId}/review-summary`)
    expect([403, 404]).toContain(review.status())
    const queue = await json(outsider.api, 'GET', '/import/jobs')
    expect(queue.some(row => row.jobId === jobId)).toBeFalsy()
    expect((await send(outsider.api, 'POST', `/api/import/jobs/${jobId}/approve`)).ok()).toBeFalsy()
  } finally {
    await Promise.allSettled([maker.context.close(), outsider.context.close()])
  }
})
