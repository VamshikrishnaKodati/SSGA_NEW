import { defineConfig, devices } from '@playwright/test'

if (!/^ssga_it_[a-f0-9]{12}$/.test(process.env.SSGA_INTEGRATION_DB || '')) {
  throw new Error('Run scripts/run-integration.py to use a disposable integration database')
}

export default defineConfig({
  testDir: './integration',
  workers: 1,
  retries: 0,
  forbidOnly: true,
  timeout: 120000,
  outputDir: '../.integration.local/browser-results',
  reporter: 'list',
  use: {
    baseURL: 'http://127.0.0.1:18731',
    actionTimeout: 15000,
    ...devices['Desktop Chrome'],
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure',
  },
})
