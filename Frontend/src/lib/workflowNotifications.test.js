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
