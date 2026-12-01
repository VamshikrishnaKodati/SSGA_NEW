import { test, expect } from '@playwright/test'
import path from 'node:path'

const PASSWORD = process.env.E2E_PASSWORD || 'Password@123'
const FIXTURE = path.join(process.cwd(), 'tests', 'fixtures', 'e2e_payroll_approval.xlsx')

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

function nav(page) {
  return page.getByRole('navigation', { name: 'Application modules' })
}

test('import maker submits, approver approves, finalizer imports', async ({ browser }) => {
  test.setTimeout(240000)

  const maker = await loginAs(browser, 'sysadmin')
  await nav(maker.page).getByRole('button', { name: 'Data import', exact: true }).click()
  await maker.page.getByLabel('Workbook layout').selectOption('WIDE')
  await maker.page.locator('input[type="file"]').setInputFiles(FIXTURE)
  await expect(maker.page.locator('.import-job-badge')).toContainText('Job #', { timeout: 30000 })
  const jobId = Number((await maker.page.locator('.import-job-badge').innerText()).match(/Job #(\d+)/)[1])
  await expect(maker.page.getByRole('button', { name: 'Save all mappings' })).toBeEnabled({ timeout: 30000 })

  await maker.page.getByRole('button', { name: 'Auto-map', exact: true }).click()
  await maker.page.getByRole('button', { name: 'Save all mappings' }).click()
  await expect(maker.page.getByRole('heading', { name: 'Validate mapped data' })).toBeVisible({ timeout: 30000 })
  await maker.page.getByRole('button', { name: 'Validate all sheets' }).click()
  await expect(maker.page.getByText('All importable sheets passed validation.')).toBeVisible({ timeout: 60000 })

  await maker.page.locator('.import-stepper-list').getByRole('button', { name: 'Review', exact: true }).click()
  await expect(maker.page.getByRole('heading', { name: 'Review & assign' })).toBeVisible({ timeout: 30000 })
  await maker.page.getByRole('button', { name: 'Submit for approval', exact: true }).click()
  const submitDialog = maker.page.getByRole('dialog', { name: 'Submit for approval?' })
  await submitDialog.getByRole('button', { name: 'Submit for approval', exact: true }).click()
  await expect(maker.page.getByText(/Submitted for approval\. Approval required from/)).toBeVisible({ timeout: 30000 })
  await maker.context.close()

  const approver = await loginAs(browser, 'gm_md')
  await nav(approver.page).getByRole('button', { name: 'Approval inbox', exact: true }).click()
  const importRow = approver.page.locator('table tbody tr', { hasText: 'e2e_payroll_approval.xlsx' })
  await expect(importRow).toBeVisible({ timeout: 30000 })
  await importRow.getByRole('button', { name: 'Approve', exact: true }).click()
  await expect(importRow).toHaveCount(0, { timeout: 30000 })
  await approver.context.close()

  const finalizer = await loginAs(browser, 'fin_finalizer')
  await nav(finalizer.page).getByRole('button', { name: 'Data import', exact: true }).click()
  await finalizer.page.getByPlaceholder('Job ID').fill(String(jobId))
  await finalizer.page.getByRole('button', { name: 'Open job' }).click()
  await expect(finalizer.page.getByRole('button', { name: 'Import approved data', exact: true })).toBeEnabled({ timeout: 30000 })
  await finalizer.page.getByRole('button', { name: 'Import approved data', exact: true }).click()
  const importDialog = finalizer.page.getByRole('dialog', { name: 'Import approved data?' })
  await importDialog.getByRole('button', { name: 'Import approved data', exact: true }).click()
  await expect(finalizer.page.locator('.import-progress-heading')).toContainText('Import processing complete', { timeout: 60000 })
  await expect(finalizer.page.locator('.import-progress-heading')).toContainText('Imported')
  await finalizer.context.close()
})
