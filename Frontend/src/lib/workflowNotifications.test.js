import { test } from 'node:test'
import assert from 'node:assert/strict'
import { workflowNotifications } from './workflowNotifications.js'

test('approval alerts exclude the uploader and submitter, including string IDs', () => {
  const row = { jobId: 37, status: 'AWAITING_APPROVAL', uploadedBy: '1', submittedBy: 2, fileName: 'synthetic.xlsx' }
  for (const id of [1, '2']) assert.deepEqual(workflowNotifications('import', [row], { id, canApprove: true }), [])
  assert.deepEqual(workflowNotifications('import', [row], { id: 3, canApprove: false }), [])
  const [notification] = workflowNotifications('import', [row], { id: 3, canApprove: true })
  assert.equal(notification.route, 'approvals')
  assert.equal(notification.actionable, true)
})

test('returned work belongs to its maker and published statements do not inflate the action count', () => {
  const returned = { jobId: 38, returnedForCorrection: true, uploadedBy: 1 }
  assert.equal(workflowNotifications('import', [returned], { id: 1 })[0].actionable, true)
  assert.deepEqual(workflowNotifications('import', [returned], { id: 2 }), [])
  const statements = workflowNotifications('statement', [{ id: 1, status: 'ISSUED' }, { id: 2, status: 'WITHDRAWN' }], { id: 1 })
  assert.equal(statements.length, 1)
  assert.equal(statements[0].route, 'statements')
  assert.equal(statements[0].actionable, undefined)
})

test('payroll maker never receives own approval; a rejected import belongs to its maker', () => {
  assert.deepEqual(workflowNotifications('payroll', [{ batchId: 8, status: 'SUBMITTED', makerId: '1' }], { id: 1, canApprove: true }), [])
  assert.equal(workflowNotifications('import', [{ jobId: 9, status: 'REJECTED', uploadedBy: 1 }], { id: 1 })[0].route, 'imports?jobId=9')
})

test('finalization notifications require permission and an independent actor', () => {
  const batch = { batchId: 8, periodId: 2, divisionId: 3, status: 'APPROVED', makerId: 1, checkerId: '2' }
  for (const id of [1, 2]) assert.equal(workflowNotifications('payroll', [batch], { id, canFinalize: true }).some(row => row.actionable), false)
  assert.deepEqual(workflowNotifications('payroll', [batch], { id: 3, canFinalize: false }), [])
  assert.equal(workflowNotifications('payroll', [batch], { id: 3, canFinalize: true })[0].route, 'payroll?batchId=8&periodId=2&divisionId=3')
  assert.equal(workflowNotifications('statement', [{ id: 1, status: 'ISSUED', generatedAt: '2026-12-03' }], { id: 1 })[0].date, '2026-12-03')
})
