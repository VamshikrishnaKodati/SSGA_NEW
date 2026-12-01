import integration from './playwright.integration.config.js'

export default {
  ...integration,
  testDir: './acceptance',
  testIgnore: process.env.SSGA_PAYROLL_EVIDENCE_DIR ? [] : ['**/payroll-proof.spec.js'],
  outputDir: '../.integration.local/acceptance-results',
}
