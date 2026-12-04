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
].map(batch => ({ ...batch, periodId: 1, periodLabel: 'Oct 2026', divisionId: 17, divisionName: 'Division 17', wingName: 'Wing 03', runType: 'MONTHLY', runNo: 1, employeeCount: 2, grossTotal: 72500.75, deductionTotal: 4750.5, netTotal: 67750.25, version: 4, submittedBy: batch.status === 'SUBMITTED' ? 1 : null, submittedByName: batch.status === 'SUBMITTED' ? 'Synthetic Maker' : null, makerName: 'Synthetic Maker', checkerName: 'Synthetic Checker', createdAt: '2026-11-30T10:00:00Z', submittedAt: '2026-11-30T12:00:00Z', transactions: [] }))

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
      const selected = current.assignments.find(row => row.assignmentId === assignmentId)
      current = { ...current, activeAssignmentId: assignmentId, activeAssignment: selected, authorities: selected.authorities || current.authorities }
      response = current
    } else if (key === '/api/import/jobs') response = current.activeAssignmentId === 2 ? [] : jobs
    else if (key === '/api/payroll/batches') response = current.activeAssignmentId === 2 ? [] : batches
    else if (key === '/api/payroll/batches/generation-readiness') response = { periodId: 1, divisionId: 17, runType: url.searchParams.get('runType'), ready: true, employeeCount: 2, affectedEmployees: 0, issues: [], employees: [{ employeeId: 1, employeeCode: 'SYN-1', hrmsId: 'HRMS-1', name: 'Synthetic Employee', issues: [] }] }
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
    } else if (/\/payroll\/batches\/\d+\/approvals$/.test(key)) response = [{ action: 'APPROVE', actedBy: 2, actedByName: 'Synthetic Checker', actedAt: '2026-11-30T12:00:00Z', remarks: 'Synthetic approval' }]
    else if (/\/payroll\/batches\/\d+$/.test(key)) response = batches.find(row => key.endsWith('/' + row.batchId))
    else if (/\/payroll\/batches\/\d+\/summary$/.test(key)) response = batches.find(row => key.includes('/' + row.batchId + '/'))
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

test('admin prioritizes payroll work and quick access with timestamped health and no detailed analytics', async ({ page }) => {
  await mock(page, admin)
  await page.goto('/#/dashboard')
  await expect(page.getByRole('button', { name: 'Manage users and access', exact: true })).toBeVisible()
  const health = page.locator('.kpi').filter({ hasText: 'Service health' })
  await expect(health).toContainText('UP')
  await expect(health).toContainText('Last checked')
  await expect(page.getByTitle('Open Active accounts', { exact: true })).toContainText('2')
  await expect(page.getByTitle('Open Inactive accounts', { exact: true })).toContainText('1')
  await expect(page.getByRole('region', { name: 'Recent access changes' })).toContainText('Synthetic Admin')
  await expect(page.getByRole('region', { name: 'Organization analytics' })).toHaveCount(0)
  const work = await page.locator('.dashboard-work').boundingBox()
  const summary = await page.getByRole('region', { name: 'Administrator dashboard summary' }).boundingBox()
  expect(work.y).toBeLessThan(summary.y)
  const shortcuts = page.locator('.role-dashboard-links')
  for (const label of ['User management', 'Role management', 'Audit trail']) await expect(shortcuts.getByRole('button').filter({ hasText: label })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Open Reports', exact: true })).toBeVisible()
  const lowContrast = await page.locator('.role-dashboard').evaluate(root => {
    const rgb = value => value.match(/[\d.]+/g).map(Number)
    const luminance = color => rgb(color).slice(0, 3).map(value => value / 255).map(value => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4).reduce((sum, value, i) => sum + value * [0.2126, 0.7152, 0.0722][i], 0)
    return [...root.querySelectorAll('.inline-meta, .kpi-foot, .panel-head p, .service-card small, .dashboard-work-item dt, .dashboard-work-item dd, .status-chip, button')].filter(el => el.checkVisibility()).flatMap(el => {
      let parent = el
      while (parent && (rgb(getComputedStyle(parent).backgroundColor)[3] ?? 1) === 0) parent = parent.parentElement
      const foreground = luminance(getComputedStyle(el).color)
      const background = luminance(parent ? getComputedStyle(parent).backgroundColor : 'rgb(255, 255, 255)')
      const ratio = (Math.max(foreground, background) + 0.05) / (Math.min(foreground, background) + 0.05)
      return ratio < 4.5 ? [{ text: el.textContent.trim(), ratio }] : []
    })
  })
  expect(lowContrast).toEqual([])
  await page.screenshot({ path: '../.integration.local/dashboard-admin-actions.png', fullPage: true })
})

test('operator sees only their work, handoffs and validation errors; keyboard resumes the linked job', async ({ page }) => {
  await mock(page, maker)
  await page.goto('/#/dashboard')
  const queue = page.getByRole('region', { name: 'Dashboard work queue', exact: true })
  for (const text of ['Ready to submit', 'Resolve validation errors', 'Returned · Correct and resubmit']) await expect(queue).toContainText(text)
  await expect(queue).not.toContainText('synthetic-36.xlsx')
  await expect(queue.getByRole('article', { name: 'Payroll #20', exact: true })).toHaveCount(0)
  await expect(queue.getByRole('article', { name: 'Import #32', exact: true })).toHaveCount(0)
  await expect(queue.getByRole('article').first()).toHaveAttribute('aria-label', 'Import #35')
  await expect(page.getByRole('group', { name: 'Workflow filter' }).getByRole('button', { name: /^Finalization/ })).toHaveCount(0)
  await expect(page.getByRole('region', { name: 'Dashboard work queue', exact: true })).toContainText('Ready to submit')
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
  await expect(page.getByRole('region', { name: 'Dashboard work queue', exact: true })).toContainText('#32')
  const queue = page.getByRole('region', { name: 'Dashboard work queue', exact: true })
  await expect(queue).toContainText('#20')
  await expect(queue).toContainText('2 / 2 verified')
  await expect(page.getByRole('group', { name: 'Workflow filter' }).getByRole('button', { name: /^Finalization/ })).toHaveCount(0)
  await queue.getByRole('button', { name: 'Review batch #20', exact: true }).click()
  await expect(page).toHaveURL(/#\/approvals\?batchId=20$/)
  await expect(page.getByRole('dialog').getByRole('heading', { name: 'Batch #20', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Approve batch', exact: true })).toBeEnabled()
})

test('import actions follow state and failed refresh keeps the confirmed outcome', async ({ page }) => {
  let fail = false
  await mock(page, checker, { '/api/import/jobs/33/progress': async route => {
    await route.fulfill(fail ? { status: 503, body: 'Synthetic unavailable' } : { json: jobs.find(row => row.jobId === 33) })
  } })
  await page.goto('/#/imports?jobId=33')
  const status = page.getByRole('region', { name: 'Import workflow status' })
  await expect(status).toContainText('Approved · Import pending')
  await expect(page.getByRole('button', { name: 'Approve', exact: true })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Reject', exact: true })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Import approved data', exact: true })).toHaveCount(0)
  await expect(page.locator('.definition-list')).toContainText('Synthetic Checker')
  fail = true
  await page.getByRole('button', { name: 'Refresh status', exact: true }).click()
  await expect(page.getByRole('alert')).toContainText('Refresh status')
  await expect(status).toContainText('Approved · Import pending')
})

test('finalization follows the active permission and excludes jobs approved by the current user', async ({ page }) => {
  await mock(page, { ...checker, authorities: [...checker.authorities, 'payroll.finalize'], userId: 2 })
  await page.goto('/#/dashboard')
  const jobsQueue = page.getByRole('region', { name: 'Dashboard work queue', exact: true })
  await jobsQueue.getByRole('button', { name: /^Finalization/ }).click()
  await expect(jobsQueue.getByText('No items pending for these filters.', { exact: true })).toBeVisible()
  await expect(jobsQueue.getByRole('button', { name: /Review finalization/ })).toHaveCount(0)
})

test('an authorized independent finalizer sees both queues and the last import actor', async ({ page }) => {
  await mock(page, { ...checker, authorities: [...checker.authorities, 'payroll.finalize'] })
  await page.goto('/#/dashboard')
  const queue = page.getByRole('region', { name: 'Dashboard work queue', exact: true })
  await expect(queue).toContainText('#33')
  await expect(queue).toContainText('Last: Synthetic Checker')
  await expect(queue.getByRole('button', { name: 'Review import finalization #33', exact: true })).toBeVisible()
  await expect(page.getByRole('region', { name: 'Dashboard work queue', exact: true })).toContainText('#21')
})

test('loading, failure with Retry and empty import queue are distinct', async ({ page }) => {
  let release
  let fail = true
  const gate = new Promise(resolve => { release = resolve })
  await mock(page, maker, { '/api/import/jobs': async route => { await gate; await route.fulfill(fail ? { status: 503, body: 'Synthetic unavailable' } : { json: [] }) } })
  await page.goto('/#/dashboard')
  const queue = page.getByRole('region', { name: 'Dashboard work queue', exact: true })
  await expect(queue.locator('[aria-busy=true]')).toBeVisible()
  await expect(queue.getByText('No items pending.', { exact: true })).toHaveCount(0)
  release()
  await expect(queue.getByText('Couldn’t load import jobs', { exact: true })).toBeVisible()
  await expect(queue.getByText('No items pending.', { exact: true })).toHaveCount(0)
  fail = false
  await queue.getByRole('button', { name: 'Retry', exact: true }).click()
  await queue.getByRole('group', { name: 'Record type filter' }).getByRole('button', { name: /^Import/ }).click()
  await expect(queue.getByText('No items pending for these filters.', { exact: true })).toBeVisible()
})

test('switching assignments with identical permissions reloads queues and removes the previous scope', async ({ page }) => {
  const second = { ...checker.activeAssignment, assignmentId: 2, divisionId: 18, divisionName: 'Division 18', scopeLabel: 'Division 18' }
  const calls = await mock(page, { ...checker, assignments: [checker.activeAssignment, second] })
  await page.goto('/#/dashboard')
  await expect(page.getByRole('region', { name: 'Dashboard work queue', exact: true })).toContainText('#32')
  const before = calls.filter(key => key === '/api/import/jobs').length
  await page.getByRole('combobox', { name: 'Active role and scope', exact: true }).selectOption('2')
  await expect(page.getByLabel('Dashboard active role and scope')).toHaveText('Approving Authority · Wing 03 / Division 18')
  const queue = page.getByRole('region', { name: 'Dashboard work queue', exact: true })
  await expect(queue.getByText('No items pending.', { exact: true })).toBeVisible()
  await expect(queue).not.toContainText('#32')
  expect(calls.filter(key => key === '/api/import/jobs').length).toBeGreaterThan(before)
})

test('all nine SRS roles and permission-gated Finalizer retain their primary action and task-first desktop/mobile layout', async ({ page }) => {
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
    ['FINANCE_FINALIZER', ['payroll.view', 'payroll.finalize'], 'Review finalization'],
  ]) {
    await page.unroute('**/api/**')
    await mock(page, user(role, permissions))
    await page.goto('/#/dashboard')
    await page.reload()
    await expect(page.getByLabel('Dashboard active role and scope')).toHaveText(`${user(role, permissions).activeAssignment.roleName} · Wing 03 / Division 17`)
    await expect(page.getByRole('button', { name: label, exact: true })).toBeVisible()
    const main = page.locator('.dashboard-work')
    const first = { SYS_ADMIN: 'Needs attention', ORG_ADMIN: 'Recent employee registrations', WING_ADMIN: 'Payroll status by division', DIVISION_ADMIN: 'Current payroll period', PAYROLL_OPERATOR: 'My work', APPROVING_AUTH: 'Approval Inbox', EMPLOYEE_SELF: 'My published salary', AUDITOR: 'Audit event search', FINANCE_FINALIZER: 'Ready for finalization' }[role]
    if (first) await expect(main.getByRole('heading').first()).toHaveText(first)
    else await expect(main.getByRole('button', { name: 'Division-wise', exact: true })).toBeVisible()
    await expect(page.getByRole('region', { name: 'Organization analytics' })).toHaveCount(0)
    for (const width of [1440, 375]) {
      await page.setViewportSize({ width, height: 900 })
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
      if (width === 375) await expect.poll(async () => { const box = await page.locator('aside.shell-sidebar').boundingBox(); return box.x + box.width }).toBeLessThanOrEqual(1)
      await page.screenshot({ path: `../.integration.local/dashboard-refined-${role}-${width}.png`, fullPage: true })
    }
  }
})

test('a finalizer title alone grants no finalization cards or links', async ({ page }) => {
  await mock(page, user('FINANCE_FINALIZER', []))
  await page.goto('/#/dashboard')
  await expect(page.getByRole('heading', { name: 'Workflow dashboard', exact: true })).toBeVisible()
  await expect(page.getByRole('group', { name: 'Workflow filter' }).getByRole('button', { name: /^Finalization/ })).toHaveCount(0)
  await expect(page.getByRole('button', { name: /Approved batch queue|Review finalization/ })).toHaveCount(0)
})

test('a batch link outside the loaded scope shows an error and never opens its details', async ({ page }) => {
  const calls = await mock(page, checker)
  await page.goto('/#/payroll?batchId=20&periodId=1&divisionId=18')
  await expect(page.getByRole('alert')).toContainText('The requested payroll period or division is unavailable in this scope.')
  await expect(page.getByRole('heading', { name: /^Payroll batch #20/ })).toHaveCount(0)
  expect(calls).not.toContain('/api/payroll/batches/20/summary')
})

test('operator sees the affected employee and next action for a blocking payroll exception', async ({ page }) => {
  const calls = await mock(page, maker, {
    '/api/payroll/batches/22/readiness': route => route.fulfill({ json: { status: 'DRAFT', issues: ['EMP-001 has a negative component amount.'], rowIssues: [{ transactionId: 91, hrmsId: 'EMP-001', name: 'Synthetic Employee' }], totalTransactions: 2, verifiedTransactions: 0, readyToVerify: false, readyToSubmit: false } }),
    '/api/payroll/batches/22/transactions/91': route => route.fulfill({ json: { transactionId: 91, hrmsId: 'EMP-001', name: 'Synthetic Employee', gross: 0, deductions: 0, net: 0, lines: [] } }),
  })
  await page.goto('/#/dashboard')
  const queue = page.getByRole('region', { name: 'Dashboard work queue', exact: true })
  await expect(queue).toContainText('EMP-001 has a negative component amount.')
  await expect(queue).toContainText('Resolve blocking exceptions')
  await page.goto('/#/payroll?batchId=22&periodId=1&divisionId=17')
  await expect(page.getByRole('region', { name: 'Payroll batch summary' })).toContainText('Blocking issues1')
  await page.getByRole('button', { name: 'Review Synthetic Employee', exact: true }).click()
  await expect(page.getByRole('dialog', { name: 'Synthetic Employee', exact: true })).toContainText('HRMS EMP-001')
  expect(calls).toContain('/api/payroll/batches/22/transactions/91')
})

test('admin health accepts the live API plain-text response and records its check time', async ({ page }) => {
  await mock(page, admin, { '/api/health': route => route.fulfill({ contentType: 'text/plain', body: 'SSGA API is running' }) })
  await page.goto('/#/dashboard')
  const health = page.getByTitle('Open Service health', { exact: true })
  await expect(health).toContainText('Reachable')
  await expect(health).toContainText('Last checked')
})

test('organization, wing and division dashboards expose registrations, corrections and scoped payroll status', async ({ page }) => {
  for (const role of ['ORG_ADMIN', 'WING_ADMIN', 'DIVISION_ADMIN']) {
    await page.unroute('**/api/**')
    await mock(page, user(role, ['employee.view', 'division.view', 'payroll.view', 'salary.manage', 'statement.view']), {
      '/api/employees': route => route.fulfill({ json: [{ id: 4, hrmsId: 'T-0004', name: 'Synthetic Recent Employee', divisionId: 17, divisionName: 'Division 17', status: 'ACTIVE', createdAt: '2026-12-03T00:00:00Z' }] }),
      '/api/statements': route => route.fulfill({ json: [{ id: 1, employeeName: 'Synthetic Recent Employee', status: 'ISSUED', periodLabel: 'Oct 2026', statementNo: 'SYN-001' }] }),
    })
    await page.goto('/#/dashboard'); await page.reload()
    await expect(page.getByRole('region', { name: 'Recent employee registrations', exact: true })).toContainText('Synthetic Recent Employee')
    await expect(page.getByRole('region', { name: 'Employee records needing attention', exact: true })).toContainText('Review temporary identity')
    await expect(page.getByRole('region', { name: 'Payroll status by division', exact: true })).toContainText('Division 17')
    await expect(page.getByRole('region', { name: 'Import status in scope', exact: true })).toContainText('synthetic-31.xlsx')
    await expect(page.getByRole('region', { name: 'Recent issued statements', exact: true })).toContainText('SYN-001')
  }
})

test('employee dashboard reads the latest issued snapshot, excludes withdrawn history and downloads its PDF', async ({ page }) => {
  const calls = await mock(page, user('EMPLOYEE_SELF', ['payslip.view_self']), {
    '/api/statements': route => route.fulfill({ json: [
      { id: 1, status: 'ISSUED', periodLabel: 'Oct 2026', statementNo: 'SYN-001', generatedAt: '2026-10-31T00:00:00Z' },
      { id: 2, status: 'WITHDRAWN', periodLabel: 'Nov 2026', statementNo: 'WITHDRAWN-002', generatedAt: '2026-11-30T00:00:00Z' },
    ] }),
    '/api/statements/1': route => route.fulfill({ json: { payload: { totals: { gross: 45000, deductions: 3000, net: 42000 } } } }),
    '/api/statements/1/download': route => route.fulfill({ contentType: 'application/pdf', body: '%PDF-1.4 synthetic browser download' }),
  })
  await page.goto('/#/dashboard')
  const salary = page.getByRole('region', { name: 'My published salary', exact: true })
  await expect(salary).toContainText('42,000.00')
  await expect(salary).not.toContainText('WITHDRAWN-002')
  const download = page.waitForEvent('download')
  await salary.getByRole('button', { name: 'Download PDF', exact: true }).click()
  expect((await download).suggestedFilename()).toBe('SYN-001.pdf')
  expect(calls).not.toContain('/api/employees')
})

test('report dashboard filters periods and compares recent totals; earnings graph stays on Reports', async ({ page }) => {
  await mock(page, user('REPORT_USER', ['report.view', 'export.download']), {
    '/api/reports/division-summary': route => route.fulfill({ json: [
      { divisionId: 17, divisionName: 'Division 17', wingName: 'Wing 03', gross: 100, deductions: 0, net: 100, employeeCount: 1 },
      { divisionId: 18, divisionName: 'Missing data', gross: null, deductions: null, net: null },
    ] }),
  })
  await page.goto('/#/dashboard')
  await expect(page.getByRole('combobox', { name: 'Period', exact: true })).toBeEnabled()
  await page.getByRole('combobox', { name: 'Period', exact: true }).selectOption('1')
  await expect(page.getByRole('region', { name: 'Earnings vs deductions', exact: true })).toHaveCount(0)
  await page.getByRole('button', { name: 'Monthly comparisons', exact: true }).click()
  await expect(page.getByRole('region', { name: 'Recent period reports', exact: true })).toContainText('Oct 2026')
  await page.goto('/#/reports')
  const comparison = page.getByRole('region', { name: 'Earnings vs deductions', exact: true })
  await expect(comparison).toContainText('\u20b90.00')
  await expect(comparison).toContainText('Unavailable')
  await expect(page.locator('tfoot')).toContainText('Unavailable')
})

test('auditor dashboard searches by actor/action/record and shows safe before-after summaries', async ({ page }) => {
  let query
  const calls = await mock(page, user('AUDITOR', ['audit.view']), {
    '/api/audit-events': route => {
      query = new URL(route.request().url()).searchParams
      return route.fulfill({ json: { events: [{ id: 9, action: 'PAYROLL_RECALCULATE', username: 'Synthetic Maker', entityType: 'PAYROLL_BATCH', entityId: '777', occurredAt: '2026-12-03T00:00:00Z', beforeSummary: '{"gross":100}', afterSummary: '{"gross":200}' }], offset: 0, hasMore: false } })
    },
  })
  await page.goto('/#/dashboard')
  await page.getByLabel('Username', { exact: true }).fill('Synthetic Maker')
  await page.getByLabel('Action', { exact: true }).fill('PAYROLL_RECALCULATE')
  await page.getByLabel('Record ID', { exact: true }).fill('777')
  await page.getByRole('button', { name: 'Apply filters', exact: true }).click()
  await expect.poll(() => query?.get('recordId')).toBe('777')
  await page.getByText('Before / after', { exact: true }).click()
  await expect(page.locator('pre')).toContainText('"gross":200')
  expect(calls).not.toContain('/api/employees')
})

test('Recent Jobs starts at ten rows, filters without losing scope, and names the recorded operation', async ({ page }) => {
  const list = Array.from({ length: 25 }, (_, index) => ({ jobId: index + 101, fileName: `recent-${index + 1}.xlsx`, operation: 'SALARY_ENTITLEMENTS', sourceType: 'UNCLASSIFIED', status: index % 2 ? 'VALIDATED' : 'APPROVED' }))
  await mock(page, maker, { '/api/import/jobs': route => route.fulfill({ json: list }) })
  await page.goto('/#/imports')
  await expect(page.getByRole('cell', { name: 'recent-10.xlsx', exact: true })).toBeVisible()
  await expect(page.getByRole('cell', { name: 'recent-11.xlsx', exact: true })).toHaveCount(0)
  await page.getByRole('button', { name: 'Next page', exact: true }).click()
  await expect(page.getByRole('cell', { name: 'recent-11.xlsx', exact: true })).toBeVisible()
  await page.getByLabel('Search recent jobs', { exact: true }).fill('recent-25.xlsx')
  await expect(page.getByRole('cell', { name: 'recent-25.xlsx', exact: true })).toBeVisible()
  await expect(page.getByText('Page 1 of 1', { exact: true })).toBeVisible()
  await page.getByRole('combobox', { name: 'Job status', exact: true }).selectOption('VALIDATED')
  await expect(page.getByText('No matching jobs', { exact: true })).toBeVisible()
  await expect(page.getByRole('cell', { name: 'UNCLASSIFIED', exact: true })).toHaveCount(0)
})

test('Employee Master shortcut opens registration import and active access does not inherit another assignment permission', async ({ page }) => {
  const current = user('ORG_ADMIN', ['employee.view', 'employee.create', 'division.view'])
  await mock(page, current, {
    '/api/me/access': route => route.fulfill({ json: { assignments: [current.activeAssignment], permissions: ['employee.view', 'employee.create', 'payroll.finalize'] } }),
  })
  await page.goto('/#/employees')
  await page.getByRole('button', { name: 'Import employees', exact: true }).click()
  await expect(page).toHaveURL(/operation=EMPLOYEE_MASTER$/)
  await expect(page.getByRole('combobox', { name: 'Business operation', exact: true })).toHaveValue('EMPLOYEE_MASTER')
  await page.goto('/#/my-access')
  await expect(page.locator('.definition-list')).toContainText('Not granted by the active assignment')
  await expect(page.locator('.chip-list')).not.toContainText('payroll.finalize')
  await page.getByText('Nine SRS roles', { exact: true }).click()
  await expect(page.locator('details li')).toHaveCount(9)
  await page.setViewportSize({ width: 390, height: 844 })
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
})

test('role management shows nine SRS roles and retains legacy workflow permission profiles separately', async ({ page }) => {
  const records = ['SYS_ADMIN','ORG_ADMIN','WING_ADMIN','DIV_ADMIN','PAYROLL_OPERATOR','APPROVING_AUTH','REPORT_USER','EMPLOYEE','AUDITOR','FINANCE_FINALIZER']
    .map((code, index) => ({ id: index + 1, code, name: code, maxScope: 'DIVISION', permissions: [] }))
  await mock(page, admin, {
    '/api/admin/roles': route => route.fulfill({ json: records }),
    '/api/admin/permissions': route => route.fulfill({ json: [] }),
  })
  await page.goto('/#/roles')
  await expect(page.getByText('9 of 9 SRS roles configured', { exact: true })).toBeVisible()
  await expect(page.getByRole('table').first().locator('tbody tr')).toHaveCount(9)
  await page.locator('summary').filter({ hasText: 'Legacy workflow profiles' }).click()
  await expect(page.locator('details')).toContainText('FINANCE_FINALIZER')
})


test('admin empty work is compact and desktop/mobile shortcuts remain available', async ({ page }) => {
  await mock(page, admin, {
    '/api/import/jobs': route => route.fulfill({ json: [] }),
    '/api/payroll/batches': route => route.fulfill({ json: [] }),
  })
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.goto('/#/dashboard')
  const queue = page.getByRole('region', { name: 'Dashboard work queue', exact: true })
  await expect(queue.getByText('No items pending.', { exact: true })).toBeVisible()
  await expect(queue.getByRole('button', { name: 'Approvals (0)', exact: true })).toBeVisible()
  expect((await queue.boundingBox()).height).toBeLessThan(300)
  const filter = queue.getByRole('button', { name: 'Finalization (0)', exact: true })
  await filter.focus()
  expect(await filter.evaluate(el => getComputedStyle(el).outlineStyle)).not.toBe('none')
  await page.keyboard.press('Enter')
  await expect(filter).toHaveAttribute('aria-pressed', 'true')
  for (const width of [1440, 1024, 768, 375]) {
    await page.setViewportSize({ width, height: 1000 })
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    const shortcuts = page.locator('.role-dashboard-links')
    await expect(shortcuts.getByRole('button')).toHaveCount(3)
    await expect(shortcuts.getByRole('button').filter({ hasText: 'Audit trail' })).toBeVisible()
    await page.screenshot({ path: `../.integration.local/dashboard-refined-admin-empty-${width}.png`, fullPage: true })
  }
})

test('admin queue loading and source failure preserve other work and Retry recovers', async ({ page }) => {
  let release
  let fail = true
  const gate = new Promise(resolve => { release = resolve })
  await mock(page, admin, { '/api/import/jobs': async route => {
    await gate
    await route.fulfill(fail ? { status: 503, body: 'Synthetic unavailable' } : { json: [] })
  } })
  try {
    await page.goto('/#/dashboard')
    const queue = page.getByRole('region', { name: 'Dashboard work queue', exact: true })
    await expect(queue.locator('[aria-busy=true]')).toBeVisible()
    await expect(page.locator('.role-dashboard-links').getByRole('button').filter({ hasText: 'User management' })).toBeVisible()
    await expect(queue.getByRole('article', { name: 'Payroll #20', exact: true })).toBeVisible()
    release()
    await expect(queue.getByText('Couldn’t load import jobs', { exact: true })).toBeVisible()
    await expect(queue.getByText('No items pending.')).toHaveCount(0)
    fail = false
    await queue.getByRole('button', { name: 'Retry', exact: true }).click()
    await expect(queue.getByText('Couldn’t load import jobs', { exact: true })).toHaveCount(0)
    await expect(queue.getByRole('button', { name: /^Approvals \(1\)/ })).toBeVisible()
  } finally { release?.() }
})

test('admin batch 37 exposes its independent approver, next actor and actual finalization record above the fold', async ({ page }) => {
  const batch = { ...batches[1], batchId: 37, checkerName: 'Kiran Reddy' }
  const eligibleAdmin = { ...admin, authorities: [...admin.authorities, 'payroll.view', 'payroll.approve', 'payroll.finalize'] }
  await mock(page, eligibleAdmin, {
    '/api/payroll/batches': route => route.fulfill({ json: [batch] }),
    '/api/payroll/batches/37/summary': route => route.fulfill({ json: batch }),
    '/api/payroll/batches/37/readiness': route => route.fulfill({ json: { issues: [], totalTransactions: 2, verifiedTransactions: 2, readyToFinalize: true } }),
  })
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.goto('/#/dashboard')
  const row = page.getByRole('article', { name: 'Payroll #37', exact: true })
  await expect(row).toContainText('Kiran Reddy')
  await expect(row.getByText('Approved \u00b7 Finalization pending', { exact: true })).toBeVisible()
  await expect(row).toContainText('Eligible finalizer')
  const action = row.getByRole('button', { name: 'Review payroll finalization #37', exact: true })
  const box = await action.boundingBox()
  expect(box.y + box.height).toBeLessThan(1000)
  await page.screenshot({ path: '../.integration.local/dashboard-refined-admin-1440.png', fullPage: true })
  await page.setViewportSize({ width: 375, height: 844 })
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  expect(await row.locator('dl').evaluate(el => getComputedStyle(el).gridTemplateColumns.split(' ').length)).toBe(1)
  await expect.poll(async () => { const box = await page.locator('aside.shell-sidebar').boundingBox(); return box.x + box.width }).toBeLessThanOrEqual(1)
  await action.focus()
  await expect(action).toBeFocused()
  await expect(action).toBeInViewport()
  await page.evaluate(() => window.scrollTo(0, 0))
  await page.screenshot({ path: '../.integration.local/dashboard-refined-admin-375.png', fullPage: true })
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(/#\/payroll\?batchId=37&periodId=1&divisionId=17$/)
  await expect(page.getByRole('heading', { name: /^Payroll batch #37 / })).toBeVisible()
  await expect(page.getByRole('region', { name: 'Read-only batch context', exact: true })).toContainText('Approved')
  await expect(page.getByRole('button', { name: 'Finalize & lock payroll', exact: true })).toBeVisible()
})

for (const width of [1440, 375]) {
  test(`batch 37 readiness failure stays on its row and retries independently at ${width}px`, async ({ page }) => {
    let fail = true
    const batch = { ...batches[1], batchId: 37, checkerName: 'Kiran Reddy' }
    await mock(page, admin, {
      '/api/payroll/batches': route => route.fulfill({ json: [batch, batches[0]] }),
      '/api/payroll/batches/37/summary': route => route.fulfill({ json: batch }),
      '/api/payroll/batches/37/readiness': route => route.fulfill(fail ? { status: 503, body: 'Synthetic readiness unavailable' } : { json: { issues: [], totalTransactions: 2, verifiedTransactions: 2, readyToFinalize: true } }),
    })
    await page.setViewportSize({ width, height: 900 })
    await page.goto('/#/dashboard')
    const affected = page.getByRole('article', { name: 'Payroll #37', exact: true })
    await expect(affected.getByRole('alert')).toContainText('Synthetic readiness unavailable')
    await expect(affected).toContainText('Readiness unavailable')
    await expect(page.getByRole('article', { name: 'Payroll #20', exact: true }).getByRole('button', { name: 'Review batch #20', exact: true })).toBeVisible()
    await expect(page.getByRole('article', { name: 'Import #33', exact: true })).toBeVisible()
    fail = false
    const retry = affected.getByRole('button', { name: 'Retry item #37', exact: true })
    await retry.focus()
    await page.keyboard.press('Enter')
    await expect(affected.getByRole('alert')).toHaveCount(0)
    await expect(affected.getByRole('button', { name: 'Review payroll finalization #37', exact: true })).toBeVisible()
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  })
}

test('full queue failure is never an empty queue on mobile and both sources can recover', async ({ page }) => {
  let fail = true
  await mock(page, admin, Object.fromEntries(['/api/import/jobs', '/api/payroll/batches'].map(path => [path, route => route.fulfill(fail ? { status: 503, body: 'Synthetic unavailable' } : { json: [] })])))
  await page.setViewportSize({ width: 375, height: 844 })
  await page.goto('/#/dashboard')
  const queue = page.getByRole('region', { name: 'Dashboard work queue', exact: true })
  await expect(queue.getByText('Couldn’t load import jobs', { exact: true })).toBeVisible()
  await expect(queue.getByText('Couldn’t load payroll batches', { exact: true })).toBeVisible()
  await expect(queue.getByText('No items pending.')).toHaveCount(0)
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  fail = false
  await queue.getByRole('button', { name: 'Refresh queue', exact: true }).click()
  await expect(queue.getByText('No items pending.', { exact: true })).toBeVisible()
})


test('switching active roles clears old counts and removes finalization or approval filters with the permission', async ({ page }) => {
  const reviewer = { ...checker.activeAssignment, assignmentId: 2, divisionId: 18, divisionName: 'Division 18', authorities: checker.authorities }
  const finalizer = { ...user('FINANCE_FINALIZER', []).activeAssignment, assignmentId: 3, authorities: ['ROLE_FINANCE_FINALIZER', 'payroll.view', 'payroll.finalize'] }
  await mock(page, { ...admin, assignments: [admin.activeAssignment, reviewer, finalizer] })
  await page.goto('/#/dashboard')
  const queue = page.getByRole('region', { name: 'Dashboard work queue', exact: true })
  await expect(queue.getByRole('button', { name: /^Finalization \(2\)/ })).toBeVisible()
  await page.getByRole('combobox', { name: 'Active role and scope', exact: true }).selectOption('2')
  await expect(page.getByLabel('Dashboard active role and scope')).toContainText('Division 18')
  await expect(queue.getByRole('button', { name: /^Finalization/ })).toHaveCount(0)
  await expect(queue.getByRole('button', { name: 'Approvals (0)', exact: true })).toBeVisible()
  await expect(queue.getByRole('article')).toHaveCount(0)
  await page.getByRole('combobox', { name: 'Active role and scope', exact: true }).selectOption('3')
  await expect(page.getByRole('heading', { name: 'Workflow dashboard', exact: true })).toBeVisible()
  await expect(queue.getByRole('button', { name: /^Approvals/ })).toHaveCount(0)
  await expect(queue.getByRole('button', { name: 'Finalization (2)', exact: true })).toBeVisible()
})

test('administrator quick links reach the intended user, role and audit modules by keyboard', async ({ page }) => {
  await mock(page, admin)
  for (const [label, route] of [['User management', 'access'], ['Role management', 'roles'], ['Audit trail', 'audit']]) {
    await page.goto('/#/dashboard')
    const link = page.locator('.role-dashboard-links').getByRole('button').filter({ hasText: label })
    await link.focus()
    await expect(link).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(page).toHaveURL(new RegExp('#/' + route + '$'))
    await expect(page.getByRole('heading', { level: 1 })).toContainText(label)
  }
})


test('Operator My work distinguishes reviewer remarks, blocked drafts and verified ready batches', async ({ page }) => {
  const returned = { ...batches[2], batchId: 38, status: 'REJECTED' }
  const blocked = { ...batches[2], batchId: 39 }
  await mock(page, maker, {
    '/api/payroll/batches': route => route.fulfill({ json: [returned, blocked, batches[2]] }),
    '/api/payroll/batches/38/summary': route => route.fulfill({ json: returned }),
    '/api/payroll/batches/39/summary': route => route.fulfill({ json: blocked }),
    '/api/payroll/batches/38/readiness': route => route.fulfill({ json: { issues: [], totalTransactions: 2, verifiedTransactions: 0, readyToSubmit: false } }),
    '/api/payroll/batches/39/readiness': route => route.fulfill({ json: { issues: ['EMP-123: review blocked salary input'], totalTransactions: 2, verifiedTransactions: 0, readyToSubmit: false } }),
    '/api/payroll/batches/38/approvals': route => route.fulfill({ json: [{ action: 'REJECT', actedByName: 'Synthetic Checker', remarks: 'Recheck the basic salary against the source', actedAt: '2026-11-30T12:00:00Z' }] }),
  })
  await page.goto('/#/dashboard')
  const queue = page.getByRole('region', { name: 'Dashboard work queue', exact: true })
  await expect(queue.getByRole('article').first()).toHaveAttribute('aria-label', 'Payroll #38')
  await expect(page.getByRole('article', { name: 'Payroll #38', exact: true })).toContainText('Recheck the basic salary against the source')
  await expect(page.getByRole('article', { name: 'Payroll #39', exact: true })).toContainText('EMP-123: review blocked salary input')
  await expect(page.getByRole('article', { name: 'Payroll #22', exact: true })).toContainText('Ready to submit')
})

for (const width of [1440, 375]) {
  test(`Finalizer has recorded approval details and distinct import/payroll actions at ${width}px`, async ({ page }) => {
    await mock(page, user('FINANCE_FINALIZER', ['payroll.view','payroll.finalize']), {
      '/api/import/jobs/33/workflow': route => route.fulfill({ json: { jobId: 33, status: 'APPROVED', uploadedBy: 1, approvedBy: 2, approvedByName: 'Synthetic Checker', approvedAt: '2026-11-30T12:00:00Z' } }),
    })
    await page.setViewportSize({ width, height: 900 })
    await page.goto('/#/dashboard')
    await expect(page.getByRole('heading', { name: 'Ready for finalization', exact: true })).toBeVisible()
    for (const name of ['Import #33', 'Payroll #21']) {
      const row = page.getByRole('article', { name, exact: true })
      await expect(row).toContainText('Approved by')
      await expect(row).toContainText('Synthetic Checker')
      await expect(row.locator('time')).toHaveAttribute('datetime', '2026-11-30T12:00:00Z')
    }
    await expect(page.getByRole('button', { name: 'Import approved data #33', exact: true })).toBeVisible()
    await page.getByRole('button', { name: 'Finalize & lock payroll #21', exact: true }).click()
    await expect(page.getByRole('heading', { name: /^Payroll batch #21 / })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Finalize & lock payroll', exact: true })).toBeVisible()
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  })
}


test('a checker approval deep link refuses a batch outside the authorized list before loading its details', async ({ page }) => {
  const calls = await mock(page, checker)
  await page.goto('/#/approvals?batchId=999')
  await expect(page.getByRole('alert')).toContainText('The requested approval batch is unavailable in this scope.')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  expect(calls).not.toContain('/api/payroll/batches/999')
})


test('a finalization-only active assignment gets Finalizer actions regardless of its role title', async ({ page }) => {
  await mock(page, user('APPROVING_AUTH', ['payroll.view','payroll.finalize']))
  await page.goto('/#/dashboard')
  await expect(page.getByRole('heading', { name: 'Ready for finalization', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Import approved data #33', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Finalize & lock payroll #21', exact: true })).toBeVisible()
  await expect(page.getByRole('group', { name: 'Workflow filter' }).getByRole('button', { name: /^Approvals/ })).toHaveCount(0)
})

for (const width of [1440, 375]) {
  test(`payroll list loads independently of failed readiness and retries without losing batches at ${width}px`, async ({ page }) => {
    let failed = true
    let batchLoads = 0
    await mock(page, maker, {
      '/api/payroll/batches': route => { batchLoads++; return route.fulfill({ json: batches }) },
      '/api/payroll/periods/1/scope-summary': route => route.fulfill(failed
        ? { status: 503, body: 'Synthetic scope readiness unavailable' }
        : { json: { totalEmployees: 2, activeEligibleEmployees: 2, inactiveOrExcludedEmployees: 0 } }),
    })
    await page.setViewportSize({ width, height: 900 })
    await page.goto('/#/payroll')
    await expect(page.getByRole('heading', { name: 'Payroll batches', exact: true })).toBeVisible()
    await expect(page.getByRole('list', { name: 'Payroll workflow' })).toHaveCount(0)
    await expect(page.getByLabel('Search batches', { exact: true })).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Load batches', exact: true })).toBeDisabled()
    await page.locator('#payroll-division-select').selectOption('17')
    await page.getByRole('button', { name: 'Load batches', exact: true }).click()
    const table = page.locator('table.payroll-batch-table')
    await expect(table).toContainText('#21')
    await expect(table).toContainText('Finalization pending')
    await expect(page.getByRole('button', { name: 'Generate monthly salary batch', exact: true })).toBeDisabled()
    const before = batchLoads
    failed = false
    await page.getByRole('button', { name: 'Retry readiness check', exact: true }).click()
    await expect(page.getByRole('button', { name: 'Retry readiness check', exact: true })).toHaveCount(0)
    expect(batchLoads).toBe(before)
    await expect(table).toContainText('#21')
    await table.getByRole('row').filter({ hasText: '#21' }).getByRole('button', { name: 'Open batch', exact: true }).click()
    await expect(page.getByRole('heading', { name: /^Payroll batch #21 / })).toBeVisible()
    await expect(page.locator('#payroll-division-select')).toHaveCount(0)
    await expect(page.locator('.payroll-batch-handoff')).toContainText('Finalization pending')
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  })
}

for (const eligible of [0, 2]) {
  test(`new monthly run requires loaded scope readiness with ${eligible} eligible employees`, async ({ page }) => {
    await mock(page, maker, {
      '/api/payroll/batches': route => route.fulfill({ json: [] }),
      '/api/payroll/periods/1/scope-summary': route => route.fulfill({ json: { totalEmployees: 2, activeEligibleEmployees: eligible, inactiveOrExcludedEmployees: 2 - eligible } }),
      '/api/payroll/batches/generation-readiness': route => route.fulfill({ json: { periodId: 1, divisionId: 17, runType: 'MONTHLY', ready: eligible > 0, employeeCount: eligible, affectedEmployees: 0, issues: eligible ? [] : ['No eligible employees'], employees: [] } }),
    })
    await page.goto('/#/payroll?periodId=1&divisionId=17')
    await expect(page.getByRole('button', { name: /^Next:/ })).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Generate monthly salary batch', exact: true })).toHaveCount(0)
    await page.getByRole('button', { name: 'Load batches', exact: true }).click()
    const generate = page.getByRole('button', { name: 'Generate monthly salary batch', exact: true })
    await expect(generate).toBeDisabled()
    await page.getByRole('button', { name: 'Check readiness', exact: true }).click()
    if (eligible > 0) await expect(generate).toBeEnabled()
    else await expect(generate).toBeDisabled()
  })
}

test('closed periods keep historical batches available without new-run controls', async ({ page }) => {
  await mock(page, maker, {
    '/api/payroll/periods': route => route.fulfill({ json: [{ ...period, status: 'CLOSED' }] }),
  })
  await page.goto('/#/payroll?periodId=1&divisionId=17')
  await page.getByRole('button', { name: 'Load batches', exact: true }).click()
  await expect(page.locator('table.payroll-batch-table')).toContainText('#21')
  await expect(page.getByRole('region', { name: 'New payroll run', exact: true })).toHaveCount(0)
  await expect(page.getByText(/Existing batches remain viewable/)).toBeVisible()
})

for (const width of [1440, 375]) {
  test(`employee readiness exposes missing tax before generation and recovers after correction at ${width}px`, async ({ page }) => {
    let corrected = false
    let failed = true
    let mutations = 0
    await mock(page, maker, {
      '/api/payroll/batches': route => route.fulfill({ json: [] }),
      '/api/payroll/batches/generate': route => { mutations++; return route.fulfill({ status: 500 }) },
      '/api/payroll/batches/generation-readiness': route => route.fulfill(failed ? { status: 503, body: 'Synthetic readiness failure' } : { json: {
        periodId: 1, divisionId: 17, runType: 'MONTHLY', ready: corrected,
        employeeCount: 2, affectedEmployees: corrected ? 0 : 1, issues: [],
        employees: [
          { employeeId: 1, employeeCode: 'SYN-1', hrmsId: 'HRMS-1', name: 'Synthetic Employee One', issues: corrected ? [] : [{ componentCode: 'INCOME_TAX', message: 'Import an explicit amount for HRMS-1 for this component.' }] },
          { employeeId: 2, employeeCode: 'SYN-2', hrmsId: 'HRMS-2', name: 'Synthetic Employee Two', issues: [] },
        ],
      } }),
    })
    await page.setViewportSize({ width, height: 900 })
    await page.goto('/#/payroll?periodId=1&divisionId=17')
    await page.getByRole('button', { name: 'Load batches', exact: true }).click()
    const generate = page.getByRole('button', { name: 'Generate monthly salary batch', exact: true })
    await expect(generate).toBeDisabled()
    await page.getByRole('button', { name: 'Check readiness', exact: true }).click()
    await expect(page.getByRole('region', { name: 'Employee readiness', exact: true })).toContainText('load employee readiness')
    await expect(generate).toBeDisabled()
    failed = false
    await page.getByRole('button', { name: 'Retry employee readiness', exact: true }).click()
    const readiness = page.getByRole('region', { name: 'Employee readiness', exact: true })
    await expect(readiness).toContainText('2 employees in the run')
    await expect(readiness).toContainText('Readiness blocked')
    await expect(readiness).toContainText('1 employee affected')
    const employee = readiness.locator('summary').filter({ hasText: 'Synthetic Employee One' })
    await employee.focus()
    await page.keyboard.press('Enter')
    await expect(readiness.getByText('INCOME_TAX', { exact: true })).toBeVisible()
    await expect(readiness.getByRole('button', { name: 'Fix inputs', exact: true })).toBeVisible()
    await expect(generate).toBeDisabled()
    expect(mutations).toBe(0)
    const recheck = page.getByRole('button', { name: 'Recheck readiness', exact: true })
    await recheck.hover()
    await expect(recheck).toHaveCSS('background-color', 'rgb(224, 255, 194)')
    await expect(recheck).toHaveCSS('color', 'rgb(6, 71, 52)')
    await page.screenshot({ path: `../.integration.local/payroll-readiness-${width}.png`, fullPage: true })
    corrected = true
    await page.getByRole('button', { name: 'Recheck readiness', exact: true }).click()
    await expect(readiness).toContainText('Ready to generate')
    await expect(generate).toBeEnabled()
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    expect(mutations).toBe(0)
  })
}
