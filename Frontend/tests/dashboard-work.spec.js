import { test, expect } from '@playwright/test'

function user(role, permissions, userId = 7, divisionId = 17) {
  const roleName = { SYS_ADMIN: 'System Administrator', ORG_ADMIN: 'Organization / HR Administrator', WING_ADMIN: 'Wing Administrator', DIVISION_ADMIN: 'Division Administrator', PAYROLL_OPERATOR: 'Salary / Payroll Operator', APPROVING_AUTH: 'Approving Authority', REPORT_USER: 'Report User', EMPLOYEE_SELF: 'Employee', AUDITOR: 'Auditor', FINANCE_FINALIZER: 'Finance Finalizer' }[role]
  const activeAssignment = { assignmentId: 1, roleCode: role, roleName, wingId: 3, wingName: 'Wing 03', divisionId, divisionName: `Division ${divisionId}`, scopeLabel: `Division ${divisionId}` }
  return { userId, username: 'synthetic-dashboard', authorities: ['ROLE_' + role, ...permissions], activeAssignmentId: 1, activeAssignment, assignments: [activeAssignment] }
}
const maker = user('PAYROLL_OPERATOR', ['employee.view', 'division.view', 'salary.view', 'payroll.prepare', 'payroll.verify', 'payroll.submit'], 1)
const checker = user('APPROVING_AUTH', ['employee.view', 'division.view', 'payroll.view', 'payroll.approve'])
const admin = user('SYS_ADMIN', [])
const period = { id: 1, organizationId: 1, label: 'Oct 2026', year: 2026, month: 10, startDate: '2026-10-01', endDate: '2026-10-31', status: 'OPEN' }
const division = { id: 17, wingId: 3, wingName: 'Wing 03', name: 'Division 17', organizationId: 1, status: 'ACTIVE' }
const jobs = [
  [31, 'VALIDATED', 1, 0], [32, 'AWAITING_APPROVAL', 1, 0], [33, 'APPROVED', 1, 0],
  [34, 'HAS_ERRORS', 1, 2], [35, 'REJECTED', 1, 0], [36, 'VALIDATED', 99, 0],
].map(([jobId, status, uploadedBy, errorRows]) => ({
  jobId, status, uploadedBy, submittedBy: status === 'AWAITING_APPROVAL' || status === 'APPROVED' ? uploadedBy : null,
  fileName: `synthetic-${jobId}.xlsx`, totalRows: 6, validRows: 6 - errorRows, errorRows, warningRows: 0,
  uploadedAt: '2026-11-30T10:00:00Z', submittedAt: status === 'AWAITING_APPROVAL' ? '2026-11-30T12:00:00Z' : null,
  workflow: { uploadedByName: 'Synthetic Maker', submittedByName: 'Synthetic Maker', approvedBy: status === 'APPROVED' ? 2 : null, approvedByName: 'Synthetic Checker', lastActorId: status === 'APPROVED' ? 2 : 1, lastActorName: status === 'APPROVED' ? 'Synthetic Checker' : 'Synthetic Maker', lastActedAt: '2026-11-30T12:00:00Z', periodStart: '2026-10-01', periodEnd: '2026-10-31', scopeLabel: 'Wing 03 / Division 17' },
}))
const batches = [
  { batchId: 20, status: 'SUBMITTED', makerId: 1, checkerId: null },
  { batchId: 21, status: 'APPROVED', makerId: 1, checkerId: 2 },
  { batchId: 22, status: 'DRAFT', makerId: 1, checkerId: null },
].map(batch => ({ ...batch, periodId: 1, periodLabel: 'Oct 2026', divisionId: 17, divisionName: 'Division 17', wingName: 'Wing 03', runType: 'MONTHLY', runNo: 1, employeeCount: 2, grossTotal: 72500.75, deductionTotal: 4750.5, netTotal: 67750.25, version: 4, makerName: 'Synthetic Maker', checkerName: 'Synthetic Checker', createdAt: '2026-11-30T10:00:00Z', submittedAt: '2026-11-30T12:00:00Z', transactions: [] }))

async function mock(page, initialUser, overrides = {}) {
  let current = initialUser
  const calls = []
  await page.route('**/api/**', async route => {
    const url = new URL(route.request().url())
    const key = url.pathname
    calls.push(key)
    if (overrides[key]) return overrides[key](route)
    let response
    if (key === '/api/auth/me') response = current
    else if (key === '/api/auth/csrf') response = { headerName: 'X-CSRF-TOKEN', token: 'synthetic-csrf' }
    else if (key === '/api/auth/active-assignment') {
      const assignmentId = route.request().postDataJSON().assignmentId
      current = { ...current, activeAssignmentId: assignmentId, activeAssignment: current.assignments.find(row => row.assignmentId === assignmentId) }
      response = current
    } else if (key === '/api/import/jobs') response = current.activeAssignmentId === 2 ? [] : jobs
    else if (key === '/api/payroll/batches') response = current.activeAssignmentId === 2 ? [] : batches
    else if (key === '/api/payroll/periods') response = [period]
    else if (key === '/api/divisions/my-scope') response = [{ ...division, id: current.activeAssignment.divisionId, name: current.activeAssignment.divisionName }]
    else if (key === '/api/employees' || key === '/api/statements' || key === '/api/reports/division-summary') response = []
    else if (key === '/api/health') response = { status: 'UP' }
    else if (key === '/api/admin/users') response = { users: [], total: url.searchParams.get('active') === 'false' ? 1 : 2 }
    else if (key === '/api/admin/roles') response = [{ id: 1, name: 'Synthetic role', permissions: [] }]
    else if (key === '/api/audit-events') response = { events: url.searchParams.get('module') === 'USER' ? [{ id: 1, action: 'USER_SCOPE_ASSIGN', username: 'Synthetic Admin', entityType: 'USER', entityId: '9', occurredAt: '2026-11-30T12:00:00Z' }] : [], hasMore: false }
    else if (/\/payroll\/batches\/\d+\/readiness$/.test(key)) {
      const batch = batches.find(row => key.includes('/' + row.batchId + '/'))
      response = { status: batch.status, issues: [], totalTransactions: 2, verifiedTransactions: 2, readyToVerify: batch.status === 'DRAFT', readyToSubmit: batch.status === 'DRAFT', readyToFinalize: batch.status === 'APPROVED' }
    } else if (/\/payroll\/batches\/\d+\/summary$/.test(key)) response = batches.find(row => key.includes('/' + row.batchId + '/'))
    else if (/\/payroll\/batches\/\d+\/transactions$/.test(key)) response = { items: [], totalElements: 0, totalPages: 0 }
    else if (/\/payroll\/batches\/\d+\/finalization-eligibility$/.test(key)) response = { eligible: true, version: 4 }
    else if (key.endsWith('/scope-summary')) response = { totalEmployees: 2, activeEligibleEmployees: 2, inactiveOrExcludedEmployees: 0 }
    else if (/\/import\/jobs\/\d+\/progress$/.test(key)) {
      const job = jobs.find(row => key.includes('/' + row.jobId + '/'))
      response = { ...job, periodStart: '2026-10-01', periodEnd: '2026-10-31', progressAvailable: false, events: [] }
    } else if (/\/import\/jobs\/\d+\/workflow$/.test(key)) {
      const job = jobs.find(row => key.includes('/' + row.jobId + '/'))
      response = { ...job, ...job.workflow }
    } else if (key.endsWith('/analyze')) response = { jobId: 31, status: 'VALIDATED', uploadedBy: 1, sheets: [] }
    else if (key === '/api/import/mapping-profiles') response = []
    else if (key === '/api/import/jobs/assignable-users') response = []
    await route.fulfill(response === undefined ? { status: 404, body: 'No fixture for ' + key } : { json: response })
  })
  return calls
}

test('admin actions, timestamped health, account summary and access changes precede analytics', async ({ page }) => {
  await mock(page, admin)
  await page.goto('/#/dashboard')
  await expect(page.getByRole('button', { name: 'Manage users and access', exact: true })).toBeVisible()
  const health = page.locator('.kpi').filter({ hasText: 'Service health' })
  await expect(health).toContainText('UP')
  await expect(health).toContainText('Last checked')
  await expect(page.getByTitle('Open Active accounts', { exact: true })).toContainText('2')
  await expect(page.getByTitle('Open Inactive accounts', { exact: true })).toContainText('1')
  await expect(page.getByRole('region', { name: 'Recent access changes' })).toContainText('Synthetic Admin')
  const actions = await page.locator('.role-dashboard-links').boundingBox()
  const analytics = await page.getByRole('region', { name: 'Organization analytics' }).boundingBox()
  expect(actions.y + actions.height).toBeLessThan(analytics.y)
  await page.screenshot({ path: '../.integration.local/dashboard-admin-actions.png', fullPage: true })
})

test('operator sees only their work, handoffs and validation errors; keyboard resumes the linked job', async ({ page }) => {
  await mock(page, maker)
  await page.goto('/#/dashboard')
  const queue = page.getByRole('region', { name: 'My work · Import jobs', exact: true })
  for (const text of ['Ready to submit', 'Awaiting approval', 'Approved · Import pending', 'Resolve validation errors', 'Returned · Correct and resubmit']) await expect(queue).toContainText(text)
  await expect(queue).not.toContainText('synthetic-36.xlsx')
  await expect(page.getByRole('region', { name: 'Import finalization pending', exact: true })).toHaveCount(0)
  await expect(page.getByRole('region', { name: 'My work · Payroll batches', exact: true })).toContainText('Ready to submit')
  await expect(page.getByLabel('Dashboard active role and scope')).toHaveText('Salary / Payroll Operator · Wing 03 / Division 17')
  await page.setViewportSize({ width: 390, height: 844 })
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  await expect.poll(async () => { const box = await page.locator('aside.shell-sidebar').boundingBox(); return box.x + box.width }).toBeLessThanOrEqual(1)
  await page.screenshot({ path: '../.integration.local/dashboard-operator-mobile.png', fullPage: true })
  await queue.getByRole('button', { name: 'Resume job #31', exact: true }).focus()
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(/#\/imports\?jobId=31$/)
  await expect(page.getByText('Loaded import job #31.', { exact: true })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Review & assign', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Submit for approval', exact: true })).toBeEnabled()
  await expect(page.locator('.import-job-details > div').filter({ hasText: 'Valid rows' })).toContainText('6')
  await expect(page.getByRole('button', { name: 'Back', exact: true })).toBeDisabled()
})

test('approver gets separate review queues without finalization; a batch link opens the exact batch', async ({ page }) => {
  await mock(page, checker)
  await page.goto('/#/dashboard')
  await expect(page.getByRole('region', { name: 'Import jobs awaiting approval', exact: true })).toContainText('#32')
  const queue = page.getByRole('region', { name: 'Payroll batches awaiting approval', exact: true })
  await expect(queue).toContainText('#20')
  await expect(queue).toContainText('2 / 2 verified')
  await expect(page.getByRole('region', { name: /finalization pending/ })).toHaveCount(0)
  await queue.getByRole('button', { name: 'Review batch #20', exact: true }).click()
  await expect(page).toHaveURL(/batchId=20&periodId=1&divisionId=17/)
  await expect(page.getByRole('heading', { name: 'Batch #20 · Division 17', exact: true })).toBeVisible()
})

test('finalization follows the active permission and excludes jobs approved by the current user', async ({ page }) => {
  await mock(page, { ...checker, authorities: [...checker.authorities, 'payroll.finalize'], userId: 2 })
  await page.goto('/#/dashboard')
  const jobsQueue = page.getByRole('region', { name: 'Import finalization pending', exact: true })
  await expect(jobsQueue.getByText('No items pending', { exact: true })).toBeVisible()
  await expect(page.getByRole('region', { name: 'Payroll finalization pending', exact: true }).getByText('No items pending', { exact: true })).toBeVisible()
  await expect(jobsQueue.getByRole('button', { name: /Review finalization/ })).toHaveCount(0)
})

test('an authorized independent finalizer sees both queues and the last import actor', async ({ page }) => {
  await mock(page, { ...checker, authorities: [...checker.authorities, 'payroll.finalize'] })
  await page.goto('/#/dashboard')
  const queue = page.getByRole('region', { name: 'Import finalization pending', exact: true })
  await expect(queue).toContainText('#33')
  await expect(queue).toContainText('Last: Synthetic Checker')
  await expect(queue.getByRole('button', { name: 'Review finalization #33', exact: true })).toBeVisible()
  await expect(page.getByRole('region', { name: 'Payroll finalization pending', exact: true })).toContainText('#21')
})

test('loading, failure with Retry and empty import queue are distinct', async ({ page }) => {
  let release
  let fail = true
  const gate = new Promise(resolve => { release = resolve })
  await mock(page, maker, { '/api/import/jobs': async route => { await gate; await route.fulfill(fail ? { status: 503, body: 'Synthetic unavailable' } : { json: [] }) } })
  await page.goto('/#/dashboard')
  const queue = page.getByRole('region', { name: 'My work · Import jobs', exact: true })
  await expect(queue.locator('[aria-busy=true]')).toBeVisible()
  await expect(queue.getByText('No items pending', { exact: true })).toHaveCount(0)
  release()
  await expect(queue.getByText('Couldn’t load this queue', { exact: true })).toBeVisible()
  await expect(queue.getByText('No items pending', { exact: true })).toHaveCount(0)
  fail = false
  await queue.getByRole('button', { name: 'Retry', exact: true }).click()
  await expect(queue.getByText('No items pending', { exact: true })).toBeVisible()
})

test('switching assignments with identical permissions reloads queues and removes the previous scope', async ({ page }) => {
  const second = { ...checker.activeAssignment, assignmentId: 2, divisionId: 18, divisionName: 'Division 18', scopeLabel: 'Division 18' }
  const calls = await mock(page, { ...checker, assignments: [checker.activeAssignment, second] })
  await page.goto('/#/dashboard')
  await expect(page.getByRole('region', { name: 'Import jobs awaiting approval', exact: true })).toContainText('#32')
  const before = calls.filter(key => key === '/api/import/jobs').length
  await page.getByRole('combobox', { name: 'Active role and scope', exact: true }).selectOption('2')
  await expect(page.getByLabel('Dashboard active role and scope')).toHaveText('Approving Authority · Wing 03 / Division 18')
  const queue = page.getByRole('region', { name: 'Import jobs awaiting approval', exact: true })
  await expect(queue.getByText('No items pending', { exact: true })).toBeVisible()
  await expect(queue).not.toContainText('#32')
  expect(calls.filter(key => key === '/api/import/jobs').length).toBeGreaterThan(before)
})

test('all nine SRS roles retain their dashboard, active scope and permitted primary action', async ({ page }) => {
  for (const [role, permissions, label] of [
    ['SYS_ADMIN', [], 'Manage users and access'],
    ['ORG_ADMIN', ['employee.view', 'division.view', 'payroll.view'], 'Open Employee Master'],
    ['WING_ADMIN', ['employee.view', 'division.view', 'payroll.view'], 'Review division status'],
    ['DIVISION_ADMIN', ['employee.view', 'division.view', 'payroll.view'], 'Review division payroll'],
    ['PAYROLL_OPERATOR', maker.authorities, 'Start import'],
    ['APPROVING_AUTH', checker.authorities, 'Review next item'],
    ['REPORT_USER', ['report.view'], 'Run report'],
    ['EMPLOYEE_SELF', ['payslip.view_self'], 'View my statement'],
    ['AUDITOR', ['audit.view'], 'Search audit trail'],
  ]) {
    await page.unroute('**/api/**')
    await mock(page, user(role, permissions))
    await page.goto('/#/dashboard')
    await page.reload()
    await expect(page.getByLabel('Dashboard active role and scope')).toHaveText(`${user(role, permissions).activeAssignment.roleName} · Wing 03 / Division 17`)
    await expect(page.getByRole('button', { name: label, exact: true })).toBeVisible()
  }
})

test('a finalizer title alone grants no finalization cards or links', async ({ page }) => {
  await mock(page, user('FINANCE_FINALIZER', []))
  await page.goto('/#/dashboard')
  await expect(page.getByRole('heading', { name: 'Workflow dashboard', exact: true })).toBeVisible()
  await expect(page.getByRole('region', { name: /finalization pending/ })).toHaveCount(0)
  await expect(page.getByRole('button', { name: /Approved batch queue|Review finalization/ })).toHaveCount(0)
})

test('a batch link outside the loaded scope shows an error and never opens its details', async ({ page }) => {
  const calls = await mock(page, checker)
  await page.goto('/#/payroll?batchId=20&periodId=1&divisionId=18')
  await expect(page.getByRole('alert')).toContainText('The requested payroll period or division is unavailable in this scope.')
  await expect(page.getByRole('heading', { name: /^Batch #20/ })).toHaveCount(0)
  expect(calls).not.toContain('/api/payroll/batches/20/summary')
})

test('operator sees the affected employee and next action for a blocking payroll exception', async ({ page }) => {
  await mock(page, maker, { '/api/payroll/batches/22/readiness': route => route.fulfill({ json: { status: 'DRAFT', issues: ['EMP-001 has a negative component amount.'], totalTransactions: 2, verifiedTransactions: 0, readyToVerify: false, readyToSubmit: false } }) })
  await page.goto('/#/dashboard')
  const queue = page.getByRole('region', { name: 'My work · Payroll batches', exact: true })
  await expect(queue).toContainText('EMP-001 has a negative component amount.')
  await expect(queue).toContainText('Resolve blocking exceptions')
})

test('admin health accepts the live API plain-text response and records its check time', async ({ page }) => {
  await mock(page, admin, { '/api/health': route => route.fulfill({ contentType: 'text/plain', body: 'SSGA API is running' }) })
  await page.goto('/#/dashboard')
  const health = page.getByTitle('Open Service health', { exact: true })
  await expect(health).toContainText('Reachable')
  await expect(health).toContainText('Last checked')
})
