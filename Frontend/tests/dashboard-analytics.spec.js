import { test, expect } from '@playwright/test'

// These specs mock the API and share one dev server; running them serially with a
// longer timeout avoids cold-compile races when many workers hit Vite at once.
test.describe.configure({ mode: 'serial' })
test.setTimeout(30000)

const USER = {
  userId: 1,
  username: 'org_admin',
  authorities: [
    'ROLE_ORG_ADMIN',
    'employee.view',
    'division.view',
    'payroll.view',
    'report.view',
  ],
  activeAssignmentId: 1,
  assignments: [{ assignmentId: 1, roleName: 'Organization Administrator', scopeLabel: 'Organization-wide' }],
  activeAssignment: {
    assignmentId: 1,
    roleCode: 'ROLE_ORG_ADMIN',
    roleName: 'Organization Administrator',
    scopeLabel: 'Organization-wide',
  },
}

const SYSTEM_ADMIN = {
  ...USER,
  username: 'sysadmin',
  authorities: ['ROLE_SYSTEM_ADMIN'],
  activeAssignment: {
    ...USER.activeAssignment,
    roleCode: 'ROLE_SYSTEM_ADMIN',
    roleName: 'System Administrator',
  },
  assignments: [{
    ...USER.assignments[0],
    roleName: 'System Administrator',
  }],
}

const API_FIXTURES = {
  '/api/auth/me': USER,
  '/api/employees': [
    { id: 1, divisionId: 10, divisionName: 'Water', wingId: 1, wingName: 'Operations', status: 'ACTIVE' },
    { id: 2, divisionId: 10, divisionName: 'Water', wingId: 1, wingName: 'Operations', status: 'INACTIVE' },
    { id: 3, divisionId: 20, divisionName: 'Payroll', wingId: 2, wingName: 'Finance', status: 'ACTIVE' },
  ],
  '/api/divisions/my-scope': [
    { id: 10, wingId: 1, wingName: 'Operations', name: 'Water' },
    { id: 20, wingId: 2, wingName: 'Finance', name: 'Payroll' },
  ],
  '/api/payroll/periods': [
    { id: 1, year: 2026, month: 1, label: 'Jan 2026', startDate: '2026-01-01', endDate: '2026-01-31', status: 'CLOSED' },
    { id: 2, year: 2026, month: 2, label: 'Feb 2026', startDate: '2026-02-01', endDate: '2026-02-28', status: 'CLOSED' },
  ],
  '/api/payroll/batches': [
    { batchId: 1, periodId: 1, periodLabel: 'Jan 2026', divisionId: 10, divisionName: 'Water', status: 'FINALIZED', employeeCount: 2, grossTotal: 120, deductionTotal: 20, netTotal: 100 },
    { batchId: 2, periodId: 2, periodLabel: 'Feb 2026', divisionId: 10, divisionName: 'Water', status: 'DRAFT', employeeCount: 2, grossTotal: 220, deductionTotal: 20, netTotal: 200 },
    { batchId: 3, periodId: 2, periodLabel: 'Feb 2026', divisionId: 20, divisionName: 'Payroll', status: 'APPROVED', employeeCount: 1, grossTotal: 60, deductionTotal: 10, netTotal: 50 },
    { batchId: 4, periodId: 2, periodLabel: 'Feb 2026', divisionId: 20, divisionName: 'Payroll', status: 'SUBMITTED', submittedAt: new Date().toISOString(), employeeCount: 1 },
  ],
  '/api/reports/division-summary': [],
  '/api/health': { status: 'UP' },
  '/api/statements': [],
  '/api/audit-events': { events: [], hasMore: false },
  '/api/admin/users': { users: [], total: 0 },
  '/api/admin/roles': [],
  '/api/import/jobs': [],
}

async function mockDashboardAPIs(page, user, overrides = {}) {
  await page.route('**/api/**', async (route) => {
    const path = new URL(route.request().url()).pathname
    const response = path === '/api/auth/me' ? user : { ...API_FIXTURES, ...overrides }[path]
    await route.fulfill(response === undefined
      ? { status: 404, body: `No dashboard fixture for ${path}` }
      : { json: response })
  })
}

test('Organization Admin sees all six scoped charts and filters them', async ({ page }) => {
  await mockDashboardAPIs(page, USER)

  await page.goto('/#/dashboard')

  await expect(page.getByRole('heading', { name: 'Organization dashboard' })).toBeVisible({ timeout: 20000 })
  for (const title of [
    'Employee count by Wing',
    'Active vs inactive employees',
    'Monthly net salary trend',
    'Earnings vs deductions',
    'Payroll batch status',
    'Pending approvals by age',
  ]) {
    await expect(page.getByRole('heading', { name: title })).toBeVisible()
  }

  await page.getByLabel('From date').fill('2026-02-01')
  await page.getByLabel('To date').fill('2026-02-28')
  await page.getByRole('combobox', { name: 'Wing' }).selectOption('2')
  await page.getByRole('combobox', { name: 'Division' }).selectOption('20')

  await expect(page.getByRole('list', { name: 'Employee count by Wing' })).toContainText('Finance')
  await expect(page.getByRole('img', { name: 'Monthly net salary trend' })).toContainText('Feb 2026')
  await expect(page.getByRole('img', { name: 'Monthly net salary trend' })).not.toContainText('Jan 2026')
  await expect(page.getByRole('img', { name: 'Monthly earnings and deductions stacked bar chart' })).toContainText('Feb 2026')
  await expect(page.getByRole('img', { name: 'Pending approvals by age' })).toContainText('0-2 days')

  await page.getByRole('button', { name: 'Reset filters' }).click()
  await expect(page.getByRole('list', { name: 'Employee count by Wing' })).toContainText('Operations')
  await expect(page.getByRole('list', { name: 'Employee count by Wing' })).toContainText('Finance')
})

test('System Administrator sees the analytics section and all six charts', async ({ page }) => {
  await mockDashboardAPIs(page, SYSTEM_ADMIN)

  await page.goto('/#/dashboard')

  await expect(page.getByRole('heading', { name: 'Administrator dashboard' })).toBeVisible()
  await expect(page.getByRole('region', { name: 'Organization analytics' })).toBeVisible()
  const workspaces = page.locator('.role-dashboard-links')
  await expect(workspaces.getByRole('button').filter({ hasText: 'User management' })).toBeVisible()
  await expect(workspaces.getByRole('button').filter({ hasText: 'Role management' })).toBeVisible()
  await expect(workspaces.getByRole('button').filter({ hasText: 'Audit trail' })).toBeVisible()
  const shortcutsBox = await workspaces.boundingBox()
  const analyticsBox = await page.getByRole('region', { name: 'Organization analytics' }).boundingBox()
  expect(shortcutsBox.y + shortcutsBox.height).toBeLessThanOrEqual(analyticsBox.y)
  for (const title of [
    'Employee count by Wing',
    'Active vs inactive employees',
    'Monthly net salary trend',
    'Earnings vs deductions',
    'Payroll batch status',
    'Pending approvals by age',
  ]) {
    await expect(page.getByRole('heading', { name: title })).toBeVisible()
  }
})

test('long wing names wrap and chart panels stack on a small screen', async ({ page }) => {
  const wing = 'Operations and Maintenance Wing for Water Supply, Distribution and Treatment across the Entire Metropolitan Service Area'
  await mockDashboardAPIs(page, SYSTEM_ADMIN, {
    '/api/employees': API_FIXTURES['/api/employees'].map(row => row.wingId === 1 ? { ...row, wingName: wing } : row),
    '/api/divisions/my-scope': API_FIXTURES['/api/divisions/my-scope'].map(row => row.wingId === 1 ? { ...row, wingName: wing } : row),
  })
  await page.goto('/#/dashboard')
  const bars = page.getByRole('list', { name: 'Employee count by Wing' })
  await expect(bars.getByRole('listitem').first()).toContainText(wing)
  await expect(bars.getByRole('listitem').first().locator('strong')).toHaveText('2')
  expect(await page.locator('.dashboard-analytics-grid').evaluate(el => getComputedStyle(el).gridTemplateColumns.split(' ').length)).toBe(2)
  await page.setViewportSize({ width: 390, height: 844 })
  const label = bars.getByText(wing, { exact: true })
  await expect(label).toBeVisible()
  expect(await label.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
  expect((await label.boundingBox()).height).toBeGreaterThan(30)
  expect(await page.locator('.dashboard-analytics-grid').evaluate(el => getComputedStyle(el).gridTemplateColumns.split(' ').length)).toBe(1)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await page.screenshot({ path: '../.integration.local/dashboard-mobile-review.png', fullPage: true })
})

test('zero pending approvals shows an inbox action instead of an empty chart', async ({ page }) => {
  await mockDashboardAPIs(page, SYSTEM_ADMIN, {
    '/api/payroll/batches': API_FIXTURES['/api/payroll/batches'].filter(row => row.status !== 'SUBMITTED'),
  })
  await page.goto('/#/dashboard')
  await expect(page.getByRole('heading', { name: 'No pending approvals in this scope', exact: true })).toBeVisible()
  await expect(page.getByRole('img', { name: 'Pending approvals by age' })).toHaveCount(0)
  await page.screenshot({ path: '../.integration.local/dashboard-admin-review.png', fullPage: true })
  await page.getByRole('button', { name: 'Open approval inbox', exact: true }).click()
  await expect(page).toHaveURL(/#\/approvals$/)
  await expect(page.getByRole('heading', { name: 'Approval inbox', exact: true })).toBeVisible()
})

test('a failed payroll request never appears as an empty approvals queue', async ({ page }) => {
  await mockDashboardAPIs(page, SYSTEM_ADMIN)
  let release
  const gate = new Promise(resolve => { release = resolve })
  await page.route('**/api/payroll/batches', async route => {
    await gate
    await route.fulfill({ status: 503, json: { message: 'Synthetic payroll request failed' } })
  })
  try {
    await page.goto('/#/dashboard')
    await expect(page.locator('[aria-busy="true"]')).toBeVisible()
    await expect(page.getByText('No pending approvals in this scope', { exact: true })).toHaveCount(0)
    release()
    await expect(page.getByRole('heading', { name: 'Pending approvals could not be loaded', exact: true })).toBeVisible()
    await expect(page.getByText('No pending approvals in this scope', { exact: true })).toHaveCount(0)
    await expect(page.getByRole('img', { name: 'Pending approvals by age' })).toHaveCount(0)
  } finally { release() }
})

test('pending batches without valid dates are not reported as no pending approvals', async ({ page }) => {
  await mockDashboardAPIs(page, SYSTEM_ADMIN, {
    '/api/payroll/batches': API_FIXTURES['/api/payroll/batches'].map(row => ({ ...row, status: row.status === 'SUBMITTED' ? 'UNDER_REVIEW' : row.status, submittedAt: null })),
  })
  await page.goto('/#/dashboard')
  await expect(page.getByRole('heading', { name: 'Pending approval ages unavailable', exact: true })).toBeVisible()
  await expect(page.getByText('1 pending batch has no valid submission date.')).toBeVisible()
  await expect(page.getByText('No pending approvals in this scope', { exact: true })).toHaveCount(0)
})

test('twelve payroll periods keep every data point with readable endpoint labels', async ({ page }) => {
  const periods = Array.from({ length: 12 }, (_, index) => ({
    id: index + 1, year: 2026, month: index + 1,
    label: new Date(Date.UTC(2026, index)).toLocaleDateString('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' }),
    startDate: new Date(Date.UTC(2026, index)).toISOString().slice(0, 10),
    endDate: new Date(Date.UTC(2026, index + 1, 0)).toISOString().slice(0, 10), status: 'CLOSED',
  }))
  await mockDashboardAPIs(page, SYSTEM_ADMIN, {
    '/api/payroll/periods': periods,
    '/api/payroll/batches': periods.map(period => ({ batchId: period.id, periodId: period.id, periodLabel: period.label,
      divisionId: 10, divisionName: 'Water', status: 'FINALIZED', grossTotal: 120, deductionTotal: 20, netTotal: 100 })),
  })
  await page.goto('/#/dashboard')
  const chart = page.getByRole('img', { name: 'Monthly net salary trend', exact: true })
  await expect(chart.locator('circle')).toHaveCount(12)
  await expect(chart).toContainText('Jan 2026')
  await expect(chart).toContainText('Dec 2026')
  const labels = chart.locator('text').filter({ hasText: /2026$/ })
  expect(await labels.count()).toBeLessThanOrEqual(6)
  const boxes = await labels.evaluateAll(elements => elements.map(el => {
    const box = el.getBoundingClientRect()
    return { left: box.left, right: box.right }
  }))
  for (let index = 1; index < boxes.length; index += 1) expect(boxes[index].left).toBeGreaterThan(boxes[index - 1].right)
})
