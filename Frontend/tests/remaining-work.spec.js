import { test, expect } from '@playwright/test'

const assignment = { assignmentId: 1, roleCode: 'REPORT_USER', roleName: 'Report User', scopeLabel: 'Division 1', divisionId: 1 }
const user = { userId: 1, username: 'synthetic-report', activeAssignmentId: 1, activeAssignment: assignment, assignments: [assignment],
  authorities: ['ROLE_REPORT_USER', 'report.view', 'export.download', 'employee.view', 'payroll.view', 'division.view', 'statement.view', 'statement.download', 'payslip.download_bulk'] }

async function setup(page) {
  const calls = []
  await page.route('**/api/**', async route => {
    const url = new URL(route.request().url())
    calls.push(url.pathname + url.search)
    if (url.pathname.endsWith('/export') || url.pathname === '/api/statements/bulk') {
      const format = url.searchParams.get('format')
      return route.fulfill({ body: 'synthetic download', headers: { 'content-type': 'application/octet-stream', 'content-disposition': `attachment; filename="synthetic.${format}"` } })
    }
    let body = []
    if (url.pathname === '/api/auth/me') body = user
    if (url.pathname === '/api/auth/csrf') body = { headerName: 'X-CSRF-TOKEN', token: 'synthetic' }
    if (url.pathname === '/api/payroll/periods') body = [{ id: 1, label: 'Oct 2026', startDate: '2026-10-01', status: 'OPEN' }]
    if (url.pathname === '/api/reports/division-summary') body = [
      { divisionId: 1, divisionName: 'Division 1', wingId: 1, wingName: 'Wing 1', employeeCount: 1, gross: '0.10', deductions: '0.01', net: '0.09' },
      { divisionId: 2, divisionName: 'Division 2', wingId: 1, wingName: 'Wing 1', employeeCount: 2, gross: '0.20', deductions: '0.02', net: '0.18' },
    ]
    if (url.pathname === '/api/employees') body = [{ id: 1, employeeCode: 'SYN-1', name: 'Synthetic Employee', divisionId: 1, status: 'ACTIVE' }]
    if (url.pathname === '/api/reports/employees/1/revisions') body = [{ id: 1, componentName: 'Basic Pay', oldAmount: 900, newAmount: 1000.10, effectiveFrom: '2026-10-01', reason: 'Synthetic correction', status: 'APPLIED' }]
    if (url.pathname === '/api/reports/data-quality') body = [{ code: 'PAYROLL_TOTAL_MISMATCH', affectedRecords: 0 }]
    if (url.pathname === '/api/statements') body = [{ id: 1, employeeId: 1, hrmsId: 'SYN-1', employeeName: 'Synthetic Employee', statementNo: 'SYN-STMT-1', periodId: 1, periodLabel: 'Oct 2026', divisionId: 1, version: 1, status: 'ISSUED' }]
    await route.fulfill({ json: body })
  })
  return calls
}

test('Wing aggregation and downloads use the same report scope and period', async ({ page }) => {
  const calls = await setup(page)
  await page.goto('/#/reports')
  await page.getByRole('button', { name: 'Wing-wise', exact: true }).click()
  await page.getByRole('combobox', { name: 'Period', exact: true }).selectOption('1')
  await expect(page.getByRole('cell', { name: '0.27', exact: true })).toBeVisible()
  for (const format of ['CSV', 'XLSX', 'PDF']) {
    const download = page.waitForEvent('download')
    await page.getByRole('button', { name: `Export ${format}`, exact: true }).click()
    expect((await download).suggestedFilename()).toBe(`wing-summary.${format.toLowerCase()}`)
  }
  expect(calls.filter(url => url.includes('/wing-summary/export'))).toHaveLength(3)
  expect(calls.filter(url => url.includes('/wing-summary/export')).every(url => url.includes('periodId=1'))).toBe(true)
})

test('revision history and data quality are available with keyboard and mobile layout', async ({ page }) => {
  await setup(page)
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/#/reports')
  const tab = page.getByRole('button', { name: 'Salary history', exact: true })
  await tab.focus(); await page.keyboard.press('Enter')
  await expect(tab).toHaveAttribute('aria-pressed', 'true')
  await page.getByRole('combobox', { name: 'Employee', exact: true }).selectOption('1')
  await page.getByRole('button', { name: 'View report', exact: true }).click()
  await expect(page.getByRole('cell', { name: 'Synthetic correction', exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Data quality', exact: true }).click()
  await expect(page.getByRole('cell', { name: 'PAYROLL_TOTAL_MISMATCH', exact: true })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})

test('bulk buttons require a period; confirmation dialog traps and restores keyboard focus', async ({ page }) => {
  await setup(page)
  await page.goto('/#/statements')
  const bulk = page.getByRole('region', { name: 'Bulk salary statements', exact: true })
  await expect(bulk.getByRole('button', { name: 'Combined PDF', exact: true })).toBeDisabled()
  await bulk.getByRole('combobox', { name: 'Period', exact: true }).selectOption('1')
  const download = page.waitForEvent('download')
  await bulk.getByRole('button', { name: 'Individual PDFs (ZIP)', exact: true }).click()
  expect((await download).suggestedFilename()).toBe('salary-statements-1.zip')
  const signOut = page.getByRole('button', { name: 'Sign out', exact: true })
  await signOut.click()
  const dialog = page.getByRole('dialog', { name: 'Sign out of SSGA?', exact: true })
  await expect(dialog.getByRole('button', { name: 'Close', exact: true })).toBeFocused()
  await page.keyboard.press('Shift+Tab')
  await expect(dialog.getByRole('button', { name: 'Sign out', exact: true })).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(signOut).toBeFocused()
})
