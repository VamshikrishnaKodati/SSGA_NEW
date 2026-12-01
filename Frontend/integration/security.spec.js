import { test, expect } from '@playwright/test'

const PASSWORD = 'IntegrationOnly!2026'

async function token(api) {
  const response = await api.get('/api/auth/csrf')
  expect(response.status()).toBe(200)
  expect(response.headers()['cache-control']).toContain('no-store')
  const csrf = await response.json()
  expect(csrf.headerName).toBe('X-CSRF-TOKEN')
  expect(csrf.token).toBeTruthy()
  return { [csrf.headerName]: csrf.token }
}

test('CSRF is session-bound and rotates across login, role selection and logout', async ({ request, playwright }) => {
  const other = await playwright.request.newContext({ baseURL: 'http://127.0.0.1:18731' })
  try {
    const credentials = { username: 'it_maker', password: PASSWORD }
    expect((await request.post('/api/auth/login', { data: credentials })).status()).toBe(403)
    expect((await request.post('/api/auth/login', {
      data: credentials, headers: { 'X-CSRF-TOKEN': 'invalid', Origin: 'https://untrusted.invalid' },
    })).status()).toBe(403)
    const beforeLogin = await token(request)
    const foreign = await token(other)
    expect((await request.post('/api/auth/login', { data: credentials, headers: foreign })).status()).toBe(403)
    expect((await request.post('/api/auth/login', { data: credentials, headers: beforeLogin })).status()).toBe(200)
    expect((await request.post('/api/auth/active-assignment', {
      data: { assignmentId: 1 }, headers: beforeLogin,
    })).status()).toBe(403)
    const afterLogin = await token(request)
    expect((await request.post('/api/auth/active-assignment', {
      data: { assignmentId: 1 }, headers: afterLogin,
    })).status()).toBe(200)
    expect((await request.post('/api/auth/active-assignment', {
      data: { assignmentId: 1 }, headers: afterLogin,
    })).status()).toBe(403)
    const afterRole = await token(request)
    expect((await request.post('/api/import/jobs/upload', {
      multipart: { file: { name: 'blocked.csv', mimeType: 'text/csv', buffer: Buffer.from('a,b\n1,2\n') } },
    })).status()).toBe(403)
    expect((await request.get('/api/auth/me')).status()).toBe(200)
    await request.get('/api/auth/logout')
    expect((await request.get('/api/auth/me')).status()).toBe(200)
    expect((await request.post('/api/auth/logout', { headers: afterRole })).status()).toBe(204)
    expect((await request.get('/api/auth/me')).status()).toBe(401)
    expect((await request.post('/api/auth/login', { data: credentials, headers: afterRole })).status()).toBe(403)
    expect((await request.post('/api/auth/login', {
      data: credentials, headers: await token(request),
    })).status()).toBe(200)
  } finally {
    await other.dispose()
  }
})

test('UI sign out invalidates the server session and survives reload', async ({ page }) => {
  await page.goto('/')
  await page.locator('#username').fill('it_employee')
  await page.locator('#password').fill(PASSWORD)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(page.locator('aside.shell-sidebar')).toBeVisible()
  await page.getByRole('button', { name: 'Sign out', exact: true }).click()
  await page.getByRole('dialog', { name: 'Sign out of SSGA?' })
    .getByRole('button', { name: 'Sign out', exact: true }).click()
  await expect(page.locator('#username')).toBeVisible()
  expect((await page.request.get('/api/auth/me')).status()).toBe(401)
  await page.reload()
  await expect(page.locator('#username')).toBeVisible()
})
