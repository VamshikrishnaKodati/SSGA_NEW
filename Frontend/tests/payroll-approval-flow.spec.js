import { test, expect } from '@playwright/test'

const PASSWORD = process.env.E2E_PASSWORD || 'Password@123'
const PERIOD_ID = '2'
const DIVISION_ID = '30'
const BATCH_ID = 17

async function loginAs(browser, username) {
  const context = await browser.newContext()
  const page = await context.newPage()
  await page.goto('/')
  await page.locator('#username').fill(username)
  await page.locator('#password').fill(PASSWORD)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(page.locator('aside.shell-sidebar')).toBeVisible({ timeout: 20000 })
  await expect(page).toHaveURL(/#\/dashboard/)
  return { context, page }
}

async function openBatch(page) {
  await page.getByRole('navigation', { name: 'Application modules' })
    .getByRole('button', { name: 'Payroll processing', exact: true })
    .click()
  await page.locator('#payroll-period-select').selectOption(PERIOD_ID)
  await page.locator('#payroll-division-select').selectOption(DIVISION_ID)
  await page.getByRole('button', { name: 'Load batches' }).click()
  await page.locator('table.payroll-batch-table tbody tr', { hasText: `#${BATCH_ID}` }).click()
  await expect(page.getByRole('button', { name: 'Back to batch list' })).toBeVisible({ timeout: 30000 })
}

test('maker verifies, approver approves, finalizer locks a payroll batch', async ({ browser }) => {
  test.setTimeout(240000)

  const maker = await loginAs(browser, 'payroll_off1')
  await openBatch(maker.page)
  await expect(maker.page.getByRole('button', { name: 'Verify transactions' })).toBeEnabled({ timeout: 30000 })
  await maker.page.getByRole('button', { name: 'Verify transactions' }).click()
  await expect(maker.page.getByRole('button', { name: 'Submit for approval' })).toBeEnabled({ timeout: 30000 })
  await maker.page.getByRole('button', { name: 'Submit for approval' }).click()
  await expect(maker.page.getByText('Submitted', { exact: true }).first()).toBeVisible({ timeout: 30000 })
  await maker.context.close()

  const approver = await loginAs(browser, 'gm_md')
  await approver.page.getByRole('navigation', { name: 'Application modules' })
    .getByRole('button', { name: 'Approval inbox', exact: true })
    .click()
  await approver.page.locator('table tbody tr', { hasText: `#${BATCH_ID}` }).click()
  const approve = approver.page.getByRole('button', { name: 'Approve batch' })
  await expect(approve).toBeEnabled({ timeout: 30000 })
  await approve.click()
  await expect(approver.page.getByText('Batch approved.', { exact: true })).toBeVisible({ timeout: 30000 })
  await approver.context.close()

  const finalizer = await loginAs(browser, 'fin_finalizer')
  await openBatch(finalizer.page)
  await finalizer.page.getByRole('region', { name: 'Finalize & lock payroll' })
    .getByRole('button', { name: 'Finalize & lock payroll', exact: true })
    .click()
  await finalizer.page.getByLabel(/I confirm finalization/).check()
  await finalizer.page.getByRole('button', { name: 'Confirm & finalize' }).click()
  await expect(finalizer.page.getByText('Finalized', { exact: true }).first()).toBeVisible({ timeout: 30000 })
  await finalizer.context.close()
})
