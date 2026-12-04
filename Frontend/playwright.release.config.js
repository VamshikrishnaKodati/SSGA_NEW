import integration from './playwright.integration.config.js'

export default {
  ...integration,
  testDir: './release',
  timeout: 180000,
  outputDir: '../.integration.local/remaining-work/release-browser-results',
}
