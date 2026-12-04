import { test } from 'node:test'
import assert from 'node:assert/strict'
import { reportTotals, wingSummary } from './reportTotals.js'

test('wing totals reconcile in paise and preserve missing amounts', () => {
  const rows = [
    { wingId: 1, wingName: 'Same', employeeCount: 1, gross: '0.10', deductions: '0.01', net: '0.09' },
    { wingId: 1, wingName: 'Same', employeeCount: 2, gross: '0.20', deductions: '0.02', net: '0.18' },
    { wingId: 2, wingName: 'Same', employeeCount: 1, gross: null, deductions: 0, net: null },
  ]
  assert.equal(wingSummary(rows).length, 2)
  assert.deepEqual(reportTotals(rows.slice(0, 2)), { employeeCount: 3, gross: 0.3, deductions: 0.03, net: 0.27 })
  assert.equal(wingSummary(rows)[1].gross, null)
  assert.equal(reportTotals([{ gross: '' }]).gross, null)
})
