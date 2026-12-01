import { test, expect } from '@playwright/test'

const PASSWORD = process.env.E2E_PASSWORD || 'Password@123'

async function login(page, username) {
  await page.goto('/')
  await page.locator('#username').fill(username)
  await page.locator('#password').fill(PASSWORD)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(page.locator('aside.shell-sidebar')).toBeVisible({ timeout: 20000 })
  await expect(page).toHaveURL(/#\/dashboard/)
}

function nav(page) {
  return page.getByRole('navigation', { name: 'Application modules' })
}

async function openImportJob(page, jobId) {
  await nav(page).getByRole('button', { name: 'Data import', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Data import' })).toBeVisible()
  await page.getByPlaceholder('Job ID').fill(String(jobId))
  await page.getByRole('button', { name: 'Open job' }).click()
  await expect(page.getByRole('heading', { name: 'Submit, approve & import' })).toBeVisible({ timeout: 30000 })
}

test('finalizer sees the data import queue and can open an approved job', async ({ page }) => {
  await login(page, 'fin_finalizer')

  await expect(nav(page).getByRole('button', { name: 'Approval inbox', exact: true })).toBeVisible()
  await expect(nav(page).getByRole('button', { name: 'Data import', exact: true })).toBeVisible()

  await openImportJob(page, 30)

  await expect(page.getByRole('button', { name: 'Import approved data' })).toBeEnabled()
  await expect(page.getByRole('button', { name: 'Approve', exact: true })).toBeDisabled()
})

test('approver sees the import approval queue in the inbox', async ({ page }) => {
  await login(page, 'gm_md')

  await expect(nav(page).getByRole('button', { name: 'Approval inbox', exact: true })).toBeVisible()
  await expect(nav(page).getByRole('button', { name: 'Data import', exact: true })).toHaveCount(0)

  await nav(page).getByRole('button', { name: 'Approval inbox', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Approval inbox' })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Import jobs awaiting approval' })).toBeVisible()
  await expect(page.getByText('No import jobs awaiting approval')).toBeVisible()
})

test('finalizer commits an approved import job', async ({ page }) => {
  test.skip(process.env.E2E_FINALIZE !== '1', 'Set E2E_FINALIZE=1 to run a real finalize (destructive)')
  test.setTimeout(120000)

  await login(page, 'fin_finalizer')
  await openImportJob(page, Number(process.env.E2E_FINALIZE_JOB || 28))

  await page.getByRole('button', { name: 'Import approved data' }).click()
  await page
    .getByRole('dialog', { name: 'Import approved data?' })
    .getByRole('button', { name: 'Import approved data' })
    .click()

  await expect(page.getByText(/Import finished with status/)).toBeVisible({ timeout: 90000 })
})
