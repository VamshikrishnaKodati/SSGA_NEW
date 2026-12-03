import { expect } from '@playwright/test'
import { execFileSync } from 'node:child_process'

export function sql(query) {
  const name = process.env.SSGA_INTEGRATION_DB
  if (!/^ssga_it_[a-f0-9]{12}$/.test(name || '')) throw new Error('Disposable database required')
  const uri = new URL(process.env.SSGA_TEST_DB_URL)
  if (uri.pathname !== '/' + name || uri.hostname !== '127.0.0.1') throw new Error('Database mismatch')
  return execFileSync('psql', ['-X', '-w', '-q', '-At', '-d', uri.href, '-v', 'ON_ERROR_STOP=1', '-c', query], {
    encoding: 'utf8', timeout: 15000, env: { ...process.env, PGCONNECT_TIMEOUT: '5' },
  }).trim()
}

export async function send(api, method, url, options = {}) {
  const csrf = await (await api.get('/api/auth/csrf')).json()
  return api.fetch('/api' + url, { ...options, method,
    headers: { ...options.headers, [csrf.headerName]: csrf.token } })
}

export async function json(api, method, url, data) {
  const response = method === 'GET' ? await api.get('/api' + url) : await send(api, method, url, { data })
  expect(response.ok(), url + ': ' + response.status() + ' ' + await response.text()).toBe(true)
  return response.json()
}

export async function actor(browser, role) {
  const context = await browser.newContext({ baseURL: 'http://127.0.0.1:18731' })
  const api = context.request
  const me = await json(api, 'POST', '/auth/login', {
    username: process.env['SSGA_' + role + '_USER'], password: process.env['SSGA_' + role + '_PASSWORD'],
  })
  const page = await context.newPage()
  return { context, api, page, me }
}

export async function prepare(api, name, csv, mapping) {
  const response = await send(api, 'POST', '/import/jobs/upload', { multipart: { file: {
    name: name + '.csv', mimeType: 'text/csv', buffer: Buffer.from(csv),
  } } })
  expect(response.ok(), await response.text()).toBe(true)
  const { jobId } = await response.json()
  await json(api, 'POST', `/import/jobs/${jobId}/analyze`)
  await json(api, 'PUT', `/import/jobs/${jobId}/sheets/0/mapping`, mapping)
  const validation = await json(api, 'POST', `/import/jobs/${jobId}/sheets/0/validate`)
  return { id: jobId, validation }
}

export const entitlementMapping = {
  confirmedType: 'SALARY_ENTITLEMENTS',
  columnMapping: { hrmsId: 'HRMS ID', componentCode: 'Component Code', amount: 'Amount' },
  options: { layout: 'LONG', effectiveFromDefault: '2026-11-01' },
}

export async function approve(maker, checker, id) {
  expect((await json(maker, 'POST', `/import/jobs/${id}/submit`)).status).toBe('AWAITING_APPROVAL')
  expect((await json(checker, 'POST', `/import/jobs/${id}/approve`)).status).toBe('APPROVED')
}

export async function openJob(page, id) {
  await page.goto('/#/imports')
  await page.reload()
  await page.getByPlaceholder('Job ID', { exact: true }).fill(String(id))
  await page.getByRole('button', { name: 'Open job', exact: true }).click()
  await expect(page.getByText(`Loaded import job #${id}.`, { exact: true })).toBeVisible()
}
