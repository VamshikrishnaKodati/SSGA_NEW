import { test, expect } from '@playwright/test'

const PASSWORD = process.env.E2E_PASSWORD || 'Password@123'

// Every active demo account, one per distinct spec role (see
// Frontend/src/pages/admin/Login.jsx DEMO_ACCOUNTS and
// database/seed_demo_users.sql). All share the operator-supplied password.
const ACTIVE_USERS = [
  'sysadmin',
  'orgadmin',
  'ce_om',
  'ee_div1',
  'payroll_off1',
  'gm_md',
  'fin_finalizer',
  'auditor',
  'report_user',
  'emp001',
]

async function loginAs(browser, username) {
  // A fresh context per account so one user's session cookie never leaks into
  // the next login (active users share the same password but are distinct sessions).
  const context = await browser.newContext()
  const page = await context.newPage()
  await page.goto('/')
  await page.locator('#username').fill(username)
  await page.locator('#password').fill(PASSWORD)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()

  // Users holding several role/scope assignments land on the role-selection
  // page instead of the dashboard. Activate the first assignment so every
  // active account reaches a usable dashboard.
  const roleSelection = page.getByRole('heading', { name: 'Select your active workspace' })
  if (await roleSelection.isVisible()) {
    await page.getByRole('option', { name: /·/ }).first().click()
    await page.getByRole('button', { name: 'Continue' }).click()
  }

  await expect(page.locator('aside.shell-sidebar')).toBeVisible({ timeout: 20000 })
  await expect(page).toHaveURL(/#\/dashboard/)
  return { context, page }
}

test('every active user can sign in and reach the dashboard', async ({ browser }) => {
  for (const username of ACTIVE_USERS) {
    const session = await loginAs(browser, username)
    try {
      await expect(session.page.getByRole('heading', { name: /Dashboard/ })).toBeVisible()
    } finally {
      await session.context.close()
    }
  }
})
