import { isAwaitingApproval } from './approvalInbox.js'
import { approveBlocked, finalizeBlocked } from './importGuards.js'

export function assignmentScope(assignment) {
  if (!assignment) return 'Assigned scope'
  const path = [
    assignment.wingName || (assignment.wingId != null ? `Wing ${assignment.wingId}` : ''),
    assignment.divisionName || (assignment.divisionId != null ? `Division ${assignment.divisionId}` : ''),
  ].filter(Boolean)
  return path.join(' / ') || assignment.scopeLabel || 'Assigned scope'
}

export function importNextAction(job) {
  if (job.status === 'PARTIALLY_IMPORTED') return 'Review import errors'
  if (job.status === 'REJECTED' || job.status === 'REOPENED') return 'Returned · Correct and resubmit'
  if (job.errorRows > 0 || ['HAS_ERRORS', 'FAILED'].includes(job.status)) return 'Resolve validation errors'
  return {
    UPLOADED: 'Map workbook', MAPPED: 'Validate workbook', VALIDATING: 'Validation in progress',
    VALIDATED: 'Ready to submit', AWAITING_APPROVAL: 'Awaiting approval',
    APPROVED: 'Approved · Import pending', IMPORTING: 'Import in progress',
  }[job.status] || job.status
}

export function importQueue(jobs, kind, userId, ability) {
  return jobs.filter(job => {
    const identity = { ...job, ...job.workflow }
    if (kind === 'finalize') return ability.has('payroll.finalize') && job.status === 'APPROVED' && !finalizeBlocked(userId, identity)
    if (kind === 'review') return ability.has('payroll.approve') && job.status === 'AWAITING_APPROVAL' && !approveBlocked(userId, identity)
    return ability.hasAny('salary.manage', 'payroll.prepare', 'employee.create')
      && job.uploadedBy === userId
      && !['AWAITING_APPROVAL', 'APPROVED', 'IMPORTING', 'IMPORTED', 'CANCELLED'].includes(job.status)
  })
}

export function payrollQueue(batches, kind, userId, ability) {
  return batches.filter(batch => {
    if (kind === 'finalize') return ability.has('payroll.finalize') && batch.status === 'APPROVED' && batch.makerId !== userId && batch.checkerId !== userId
    if (kind === 'review') return ability.has('payroll.approve') && isAwaitingApproval(batch.status) && batch.makerId !== userId
    return ability.hasAny('payroll.prepare', 'payroll.verify', 'payroll.submit')
      && batch.makerId === userId && ['DRAFT', 'REJECTED', 'REOPENED'].includes(batch.status)
  })
}

export function timeWaiting(timestamp, now = Date.now()) {
  const time = Date.parse(timestamp)
  if (!Number.isFinite(time)) return 'Time unavailable'
  const minutes = Math.max(0, Math.floor((now - time) / 60000))
  if (minutes < 60) return `${minutes} min`
  if (minutes < 1440) return `${Math.floor(minutes / 60)} hr`
  return `${Math.floor(minutes / 1440)} days`
}
