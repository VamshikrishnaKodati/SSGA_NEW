import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createAbility } from './permissions.js'
import { assignmentScope, importNextAction, importQueue, payrollQueue, timeWaiting } from './dashboardWork.js'

const ability = (...authorities) => createAbility({ authorities })
test('scope uses both wing and division and preserves organization/self labels', () => {
  assert.equal(assignmentScope({ wingName: 'Wing 03', divisionName: 'Division 17' }), 'Wing 03 / Division 17')
  assert.equal(assignmentScope({ scopeLabel: 'Organization-wide' }), 'Organization-wide')
})
test('import handoffs distinguish ready, submitted, approved and validation failures', () => {
  assert.equal(importNextAction({ status: 'VALIDATED', errorRows: 0 }), 'Ready to submit')
  assert.equal(importNextAction({ status: 'AWAITING_APPROVAL' }), 'Awaiting approval')
  assert.equal(importNextAction({ status: 'APPROVED' }), 'Approved · Import pending')
  assert.equal(importNextAction({ status: 'VALIDATED', errorRows: 1 }), 'Resolve validation errors')
  assert.equal(importNextAction({ status: 'PARTIALLY_IMPORTED', errorRows: 1 }), 'Review import errors')
})
test('import work belongs to the maker; review and finalization use active permissions and separation', () => {
  const jobs = [
    { jobId: 1, status: 'VALIDATED', uploadedBy: 1 },
    { jobId: 2, status: 'AWAITING_APPROVAL', uploadedBy: 2, submittedBy: 2 },
    { jobId: 3, status: 'APPROVED', uploadedBy: 2, workflow: { approvedBy: 3 } },
    { jobId: 4, status: 'APPROVED', uploadedBy: 2, workflow: { approvedBy: 1 } },
    { jobId: 5, status: 'PARTIALLY_IMPORTED', uploadedBy: 1 },
  ]
  assert.deepEqual(importQueue(jobs, 'work', 1, ability('payroll.prepare')).map(job => job.jobId), [1, 5])
  assert.deepEqual(importQueue(jobs, 'review', 1, ability('payroll.approve')).map(job => job.jobId), [2])
  assert.deepEqual(importQueue(jobs, 'review', 2, ability('payroll.approve')), [])
  assert.deepEqual(importQueue(jobs, 'finalize', 1, ability('ROLE_APPROVING_AUTHORITY')), [])
  assert.deepEqual(importQueue(jobs, 'finalize', 1, ability('payroll.finalize')).map(job => job.jobId), [3])
})
test('payroll includes under-review but excludes own approvals and the checker from finalization', () => {
  const batches = [
    { batchId: 1, status: 'SUBMITTED', makerId: 1 },
    { batchId: 2, status: 'UNDER_REVIEW', makerId: 2 },
    { batchId: 3, status: 'APPROVED', makerId: 2, checkerId: 3 },
  ]
  assert.deepEqual(payrollQueue(batches, 'review', 1, ability('payroll.approve')).map(batch => batch.batchId), [2])
  assert.deepEqual(payrollQueue(batches, 'finalize', 3, ability('payroll.finalize')), [])
  assert.deepEqual(payrollQueue(batches, 'finalize', 1, ability('payroll.approve')), [])
  assert.deepEqual(payrollQueue(batches, 'finalize', 1, ability('payroll.finalize')).map(batch => batch.batchId), [3])
})
test('waiting time distinguishes missing dates and clamps future timestamps', () => {
  assert.equal(timeWaiting(null), 'Time unavailable')
  assert.equal(timeWaiting('2026-11-01', Date.parse('2026-11-03')), '2 days')
  assert.equal(timeWaiting('2026-11-03', Date.parse('2026-11-01')), '0 min')
})


test('operator actionable work leaves on submission and stays absent after approval and finalization', () => {
  const statuses = ['DRAFT','REJECTED','REOPENED','SUBMITTED','UNDER_REVIEW','APPROVED','FINALIZED']
  const rows = statuses.map((status, batchId) => ({ batchId, status, makerId: 1 }))
  assert.deepEqual(payrollQueue(rows, 'work', 1, ability('payroll.prepare')).map(row => row.status), ['DRAFT','REJECTED','REOPENED'])
  const jobs = ['VALIDATED','REJECTED','AWAITING_APPROVAL','APPROVED','IMPORTING','IMPORTED'].map((status, jobId) => ({ jobId, status, uploadedBy: 1 }))
  assert.deepEqual(importQueue(jobs, 'work', 1, ability('payroll.prepare')).map(row => row.status), ['VALIDATED','REJECTED'])
})
