import { afterEach, mock, test } from 'node:test'
import assert from 'node:assert/strict'
import { authApi, employeeApi, importApi, statementApi } from './api.js'

afterEach(() => mock.restoreAll())

function respond(handler) {
  const calls = []
  mock.method(globalThis, 'fetch', async (url, options = {}) => {
    calls.push({ url, ...options })
    return handler(url, options)
  })
  return calls
}

const json = (body, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { 'Content-Type': 'application/json' },
})

test('safe API reads and downloads do not fetch a CSRF token', async () => {
  const calls = respond(() => json([]))
  await employeeApi.list()
  await statementApi.download(1)
  assert.deepEqual(calls.map(call => call.url), ['/api/employees', '/api/statements/1/download'])
})

test('login obtains a session token and sends it in the header', async () => {
  const calls = respond(url => json(url.endsWith('/csrf')
    ? { headerName: 'X-CSRF-TOKEN', token: 'before-login' } : { userId: 1 }))
  await authApi.login('synthetic', 'test-only')
  assert.deepEqual(calls.map(call => call.url), ['/api/auth/csrf', '/api/auth/login'])
  assert.equal(calls[1].headers['X-CSRF-TOKEN'], 'before-login')
  assert.equal(calls[0].credentials, 'include')
  assert.equal(calls[0].cache, 'no-store')
})

test('role selection fetches the current token after login rotation', async () => {
  let count = 0
  const calls = respond(url => json(url.endsWith('/csrf')
    ? { headerName: 'X-CSRF-TOKEN', token: String(++count) } : {}))
  await authApi.login('synthetic', 'test-only')
  await authApi.activateAssignment(1)
  assert.equal(calls.find(call => call.url.endsWith('/active-assignment')).headers['X-CSRF-TOKEN'], '2')
})

test('multipart uploads carry CSRF without a JSON Content-Type', async () => {
  const calls = respond(url => json(url.endsWith('/csrf')
    ? { headerName: 'X-CSRF-TOKEN', token: 'upload-token' } : { jobId: 1 }))
  await importApi.upload(new Blob(['synthetic']))
  const upload = calls.find(call => call.url.endsWith('/upload'))
  assert.equal(upload.headers['X-CSRF-TOKEN'], 'upload-token')
  assert.equal(upload.headers['Content-Type'], undefined)
  assert.ok(upload.body instanceof FormData)
})

test('a failed token fetch prevents the mutation', async () => {
  const calls = respond(() => json({ message: 'Token endpoint unavailable' }, 503))
  await assert.rejects(authApi.activateAssignment(1), /Token endpoint unavailable/)
  assert.deepEqual(calls.map(call => call.url), ['/api/auth/csrf'])
})

test('sign out posts to the server with CSRF', async () => {
  const calls = respond(url => url.endsWith('/csrf')
    ? json({ headerName: 'X-CSRF-TOKEN', token: 'logout-token' }) : new Response(null, { status: 204 }))
  await authApi.logout()
  assert.equal(calls[1].url, '/api/auth/logout')
  assert.equal(calls[1].method, 'POST')
  assert.equal(calls[1].headers['X-CSRF-TOKEN'], 'logout-token')
})

test('auto-map sends the unsaved selected type and keeps the legacy URL without it', async () => {
  const calls = respond(() => json({}))
  await importApi.autoMap(1, 0, 'SALARY_ENTITLEMENTS')
  await importApi.autoMap(1, 0)
  assert.deepEqual(calls.map(call => call.url), [
    '/api/import/jobs/1/sheets/0/automap?importType=SALARY_ENTITLEMENTS',
    '/api/import/jobs/1/sheets/0/automap',
  ])
})
