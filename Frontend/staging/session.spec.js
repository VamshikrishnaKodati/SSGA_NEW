import { test, expect } from '@playwright/test'

test('Vercel sign-in and /api/auth/me session survive a browser reload', async ({ page, context }) => {
  await page.goto('/')
  await page.getByLabel('Username', { exact: true }).fill(process.env.SSGA_STAGING_USER)
  await page.getByLabel('Password', { exact: true }).fill(process.env.SSGA_STAGING_PASSWORD)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect.poll(async () => (await context.request.get('/api/auth/me')).status()).toBe(200)
  const before = await (await context.request.get('/api/auth/me')).json()
  expect(before.username).toBe(process.env.SSGA_STAGING_USER)
  await page.reload()
  await expect.poll(async () => (await context.request.get('/api/auth/me')).status()).toBe(200)
  const after = await (await context.request.get('/api/auth/me')).json()
  expect(after.userId).toBe(before.userId)
  await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toHaveCount(0)
})
