import { test, expect } from '@playwright/test'
import { json, sql } from './helpers.js'

test('New user requires a linked employee for SELF and retains Wing/Division selectors', async ({ browser }) => {
  sql(`BEGIN;
    INSERT INTO roles(code,name,max_scope) VALUES('SYS_ADMIN','System Administrator','ORG'),('ORG_ADMIN','Organization Administrator','ORG') ON CONFLICT(code) DO NOTHING;
    INSERT INTO permissions(code,module) SELECT code,'INTEGRATION' FROM unnest(ARRAY['user.manage','role.view','role.assign','scope.bind']) code ON CONFLICT(code) DO NOTHING;
    INSERT INTO role_permissions(role_id,permission_id) SELECT r.id,p.id FROM roles r CROSS JOIN permissions p WHERE r.code='SYS_ADMIN' ON CONFLICT DO NOTHING;
    WITH account AS (
      INSERT INTO users(username,display_name,password_hash)
      SELECT 'it_self_service_admin','Synthetic Self Service Admin',password_hash FROM users WHERE username='it_maker' RETURNING id
    ) INSERT INTO user_role_scopes(user_id,role_id,valid_from)
      SELECT a.id,r.id,'2020-01-01' FROM account a CROSS JOIN roles r WHERE r.code='SYS_ADMIN';
    COMMIT;`)
  const employeeId = Number(sql("INSERT INTO employees(employee_code,hrms_id,name,division_id,date_of_joining) VALUES('SELF-100','SELF-100','Synthetic Self Service Employee',1,'2020-01-01') RETURNING id"))
  const salariesBefore = sql('SELECT count(*) FROM employee_salary_values')
  const context = await browser.newContext({ baseURL: 'http://127.0.0.1:18731' })
  try {
    await json(context.request, 'POST', '/auth/login', { username: 'it_self_service_admin', password: process.env.SSGA_MAKER_PASSWORD })
    const roles = await json(context.request, 'GET', '/admin/roles')
    const self = roles.find(role => role.maxScope === 'SELF')
    const wing = roles.find(role => role.maxScope === 'WING')
    const division = roles.find(role => role.maxScope === 'DIVISION')
    const organization = roles.find(role => role.code === 'ORG_ADMIN')
    const page = await context.newPage()
    let createRequests = 0
    page.on('request', request => { if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/admin/users') createRequests++ })
    await page.goto('/#/access')
    await page.getByRole('button', { name: 'New user', exact: true }).click()
    const form = page.getByRole('dialog', { name: 'New user', exact: true })
    const role = form.getByRole('combobox', { name: /^Role/ })
    await role.selectOption(String(wing.id))
    await form.getByRole('combobox', { name: /^Wing/ }).selectOption('1')
    await expect(form.getByLabel('Employee code', { exact: true })).not.toHaveAttribute('required')
    await role.selectOption(String(division.id))
    await form.getByRole('combobox', { name: /^Division/ }).selectOption('1')
    await role.selectOption(String(organization.id))
    await expect(form.getByRole('combobox')).toHaveCount(1)
    await role.selectOption(String(self.id))
    await expect(form.getByRole('combobox')).toHaveCount(1)
    await expect(form.getByLabel('Employee code', { exact: true })).toHaveAttribute('required', '')
    await expect(form).toContainText('Self-service access follows the linked employee record.')
    await form.getByLabel('Username', { exact: true }).fill('it_created_self')
    await form.getByLabel('Display name', { exact: true }).fill('Synthetic created self-service account')
    await form.getByLabel('Temporary password', { exact: true }).fill(process.env.SSGA_MAKER_PASSWORD)
    await form.getByRole('button', { name: 'Create user', exact: true }).click()
    await expect(form.getByRole('alert')).toContainText('Enter the employee code')
    expect(createRequests).toBe(0)
    await form.getByLabel('Employee code', { exact: true }).fill('UNKNOWN_SELF_EMPLOYEE')
    const invalid = page.waitForResponse(response => response.request().method() === 'POST' && new URL(response.url()).pathname === '/api/admin/users')
    await form.getByRole('button', { name: 'Create user', exact: true }).click()
    expect([400,404,409,422]).toContain((await invalid).status())
    expect(sql("SELECT count(*) FROM users WHERE username='it_created_self'")).toBe('0')
    await form.getByLabel('Employee code', { exact: true }).fill('  SELF-100  ')
    const created = page.waitForResponse(response => response.request().method() === 'POST' && new URL(response.url()).pathname === '/api/admin/users')
    await form.getByRole('button', { name: 'Create user', exact: true }).click()
    const response = await created
    expect(response.status()).toBe(201)
    const account = await response.json()
    expect(account.employeeCode).toBe('SELF-100')
    expect(account.mustChangePassword).toBe(true)
    expect(account.assignments).toHaveLength(1)
    expect(account.assignments[0].maxScope).toBe('SELF')
    expect(account.assignments[0].wingId).toBeNull()
    expect(account.assignments[0].divisionId).toBeNull()
    expect(sql("SELECT employee_id FROM users WHERE username='it_created_self'")).toBe(String(employeeId))
    expect(sql('SELECT count(*) FROM employee_salary_values')).toBe(salariesBefore)
    await expect(form).toHaveCount(0)
    await expect(page.getByRole('status').filter({ hasText: 'Created it_created_self' })).toBeVisible()
  } finally { await context.close() }
})
