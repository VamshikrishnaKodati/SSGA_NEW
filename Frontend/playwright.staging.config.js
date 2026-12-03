import { defineConfig, devices } from '@playwright/test'

const required = ['SSGA_STAGING_BASE_URL', 'SSGA_STAGING_USER', 'SSGA_STAGING_PASSWORD']
const missing = required.filter(name => !process.env[name])
if (missing.length) throw new Error('Missing staging inputs: ' + missing.join(', '))
const baseURL = new URL(process.env.SSGA_STAGING_BASE_URL)
if (baseURL.protocol !== 'https:' || baseURL.username || baseURL.password) throw new Error('Staging requires an HTTPS frontend URL without embedded credentials')

export default defineConfig({
  testDir: './staging', workers: 1, retries: 0,
  use: { ...devices['Desktop Chrome'], baseURL: baseURL.origin },
})
