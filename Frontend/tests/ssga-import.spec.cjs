// From Frontend/: npx playwright test ssga-import.spec.cjs --workers=1
// Required environment variables:
// SSGA_TEST_DB_URL (psql connection URI for a disposable database)
// SSGA_TEST_WORKBOOK (fresh synthetic salary-values workbook, one sheet)
// SSGA_TEST_MAPPING (JSON file containing the PUT mapping request body)
// SSGA_TEST_SALARY_ROWS (expected employee_salary_values records for this import)
// SSGA_MAKER_USER, SSGA_MAKER_PASSWORD, SSGA_CHECKER_USER, SSGA_CHECKER_PASSWORD,
// SSGA_FINALIZER_USER, SSGA_FINALIZER_PASSWORD
const { test, expect } = require('@playwright/test');
const { execFileSync } = require('node:child_process');
const { readFile } = require('node:fs/promises');
const { basename } = require('node:path');

const baseURL = process.env.SSGA_TEST_BASE_URL || 'http://localhost:5173';
const jobsPath = '/api/import/jobs';

function required(name) {
  const value = process.env[name];
  if (!value) throw new Error('Set ' + name);
  return value;
}

async function json(response) {
  expect(response.ok(), new URL(response.url()).pathname +
    ' returned ' + response.status()).toBe(true);
  return response.json();
}

async function send(api, method, url, options = {}) {
  const csrf = await json(await api.get('/api/auth/csrf'));
  return api.fetch(url, { ...options, method,
    headers: { ...options.headers, [csrf.headerName]: csrf.token } });
}

function sql(query) {
  return execFileSync('psql', ['-X', '-w', '-At', '-d', required('SSGA_TEST_DB_URL'), '-v', 'ON_ERROR_STOP=1', '-c', query], {
    env: { ...process.env, PGCONNECT_TIMEOUT: '5' },
    encoding: 'utf8',
    timeout: 10000,
  }).trim();
}

async function signIn(context, role) {
  const account = await json(await send(context.request, 'POST', '/api/auth/login', {
    data: { username: required('SSGA_' + role + '_USER'), password: required('SSGA_' + role + '_PASSWORD') },
  }));
  if (account.assignments?.length === 1) {
    await json(await send(context.request, 'POST', '/api/auth/active-assignment', {
      data: { assignmentId: account.assignments[0].assignmentId },
    }));
  }
  return json(await context.request.get('/api/auth/me'));
}

test('salary workbook: validate, submit, approve, refresh, finalize once, reconcile', async ({ browser }) => {
  test.setTimeout(90000);
  const requiredInputs = ['SSGA_TEST_WORKBOOK', 'SSGA_TEST_MAPPING', 'SSGA_TEST_SALARY_ROWS',
    'SSGA_TEST_DB_URL', ...['MAKER', 'CHECKER', 'FINALIZER'].flatMap(role =>
      ['SSGA_' + role + '_USER', 'SSGA_' + role + '_PASSWORD'])];
  const missing = requiredInputs.filter(name => !process.env[name]);
  expect(missing, 'Missing required inputs: ' + missing.join(', ')).toEqual([]);
  const expectedRows = Number(required('SSGA_TEST_SALARY_ROWS'));
  expect(Number.isSafeInteger(expectedRows) && expectedRows > 0).toBe(true);
  const workbook = required('SSGA_TEST_WORKBOOK');
  const mapping = JSON.parse(await readFile(required('SSGA_TEST_MAPPING'), 'utf8'));
  expect(sql('SELECT 1')).toBe('1');

  const contexts = [];
  try {
    for (const role of ['MAKER', 'CHECKER', 'FINALIZER']) {
      const context = await browser.newContext({ baseURL });
      contexts.push(context);
      await signIn(context, role);
    }
    const [maker, checker, finalizer] = contexts.map(context => context.request);
    const reviewer = await json(await checker.get('/api/auth/me'));
    const upload = await json(await send(maker, 'POST', jobsPath + '/upload', {
      multipart: { file: { name: basename(workbook), mimeType: 'application/octet-stream', buffer: await readFile(workbook) } },
    }));
    const id = Number(upload.jobId);
    expect(Number.isSafeInteger(id) && id > 0).toBe(true);
    const job = jobsPath + '/' + id;
    const salaryCount = () => sql('SELECT count(*) FROM public.employee_salary_values WHERE import_job_id = ' + id);
    const state = () => sql('SELECT status FROM public.import_jobs WHERE id = ' + id);
    const listed = async () => (await json(await checker.get(jobsPath)))
      .some(item => Number(item.jobId) === id && item.status === 'AWAITING_APPROVAL');

    await json(await send(maker, 'POST', job + '/analyze'));
    await json(await send(maker, 'PUT', job + '/sheets/0/mapping', { data: mapping }));
    const validation = await json(await send(maker, 'POST', job + '/sheets/0/validate'));
    expect(validation.validRows).toBeGreaterThan(0);
    expect(validation.errorRows).toBe(0);
    expect(salaryCount()).toBe('0');

    await json(await send(maker, 'POST', job + '/assignments', {
      data: { userId: reviewer.userId, assignmentRole: 'APPROVER',
        divisionId: reviewer.activeAssignment?.divisionId },
    }));
    expect(await listed()).toBe(false);
    expect((await json(await send(maker, 'POST', job + '/submit'))).status).toBe('AWAITING_APPROVAL');
    expect(await listed()).toBe(true);
    expect([403, 409]).toContain((await send(maker, 'POST', job + '/approve')).status());
    expect(state()).toBe('AWAITING_APPROVAL');

    const inbox = await contexts[1].newPage();
    await inbox.goto('/login#/approvals');
    await expect(inbox.getByText('Import jobs awaiting approval', { exact: true })).toBeVisible();
    await expect(inbox.getByText(basename(workbook), { exact: true })).toBeVisible();

    expect((await json(await send(checker, 'POST', job + '/approve'))).status).toBe('APPROVED');
    expect(salaryCount()).toBe('0');

    // Initialize CSRF once so concurrent first mutations share the session token.
    const csrf = await json(await finalizer.get('/api/auth/csrf'));
    const finalizeOptions = { timeout: 60000, headers: { [csrf.headerName]: csrf.token } };
    const finalize = finalizer.post(job + '/finalize', finalizeOptions);
    const duplicate = finalizer.post(job + '/finalize', finalizeOptions);
    const results = await Promise.all([finalize, duplicate]);
    expect(results.some(response => response.ok())).toBe(true);
    for (const response of results) expect([200, 409]).toContain(response.status());
    expect(state()).toBe('IMPORTED');
    expect(Number(salaryCount())).toBe(expectedRows);
    expect(sql("SELECT count(*) FROM public.import_job_workflow_events WHERE import_job_id = " + id + " AND action = 'FINALIZE'")).toBe('1');
    expect(await listed()).toBe(false);
    expect((await json(await finalizer.get(job + '/progress'))).status).toBe('IMPORTED');

    const page = await contexts[2].newPage();
    await page.goto('/login#/imports');
    await page.getByPlaceholder('Job ID', { exact: true }).fill(String(id));
    await page.getByRole('button', { name: 'Open job', exact: true }).click();
    await expect(page.getByText('Imported', { exact: true }).first()).toBeVisible();
    await page.reload();
    await expect(page).toHaveURL(new RegExp('#/imports\\?jobId=' + id + '$'));
    await expect(page.getByText('Loaded import job #' + id + '.', { exact: true })).toBeVisible();
    await expect(page.getByText('Imported', { exact: true }).first()).toBeVisible();
  } finally {
    await Promise.all(contexts.map(context => context.close()));
  }
});
