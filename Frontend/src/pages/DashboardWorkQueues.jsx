import { useState } from 'react'
import { importApi, payrollApi } from '../services/api.js'
import { useLoader } from '../lib/useLoader.js'
import { usePagedRows } from '../lib/usePagedRows.js'
import { assignmentScope, importNextAction, importQueue, payrollQueue, timeWaiting } from '../lib/dashboardWork.js'
import { formatDateTime, friendlyError } from '../lib/format.js'
import { isAwaitingApproval } from '../lib/approvalInbox.js'
import { Alert, ErrorState, LoadingState, Pagination, StatusChip } from '../components/ui.jsx'

export default function DashboardWorkQueues({ user, ability, onNavigate, operator = false }) {
  const importWork = operator && ability.hasAny('salary.manage', 'payroll.prepare', 'employee.create')
  const payrollWork = operator && ability.hasAny('payroll.prepare', 'payroll.verify', 'payroll.submit')
  const review = ability.has('payroll.approve')
  const finalize = ability.has('payroll.finalize')
  const finalizerView = !operator && !review && finalize
  const imports = useLoader(() => importApi.listJobs(), [user.activeAssignmentId], { enabled: importWork || review || finalize })
  const payroll = useLoader(() => payrollApi.listBatches(), [user.activeAssignmentId], { enabled: payrollWork || review || finalize })
  const [phase, setPhase] = useState('all')
  const [type, setType] = useState('all')
  const kinds = [...(importWork || payrollWork ? ['work'] : []), ...(review ? ['review'] : []), ...(finalize ? ['finalize'] : [])]
  const items = kinds.flatMap(kind => [
    ...(kind !== 'work' || importWork ? importQueue(imports.data || [], kind, user.userId, ability).map(record => ({ record, kind, type: 'Import', id: record.jobId })) : []),
    ...(kind !== 'work' || payrollWork ? payrollQueue(payroll.data || [], kind, user.userId, ability).map(record => ({ record, kind, type: 'Payroll', id: record.batchId })) : []),
  ]).sort((a, b) => priority(a.record) - priority(b.record) || b.id - a.id || a.type.localeCompare(b.type))
  const filtered = items.filter(item => (phase === 'all' || item.kind === phase) && (type === 'all' || item.type === type))
  const pages = usePagedRows(filtered, 10)
  if (!kinds.length) return null
  const incomplete = imports.loading || payroll.loading || imports.error || payroll.error
  const count = predicate => incomplete ? '' : ` (${items.filter(predicate).length})`
  const changeFilter = (setFilter, value) => { setFilter(value); pages.setPage(1) }
  return <section className="panel dashboard-work-queue" aria-label="Dashboard work queue">
    <div className="panel-head">
      <div><h2>{operator ? 'My work' : review && finalize ? 'Needs attention' : review ? 'Approval Inbox' : 'Ready for finalization'}</h2><p>Work visible to your active role and scope</p></div>
      <button className="btn ghost sm" type="button" disabled={imports.loading || payroll.loading} onClick={() => { imports.reload(); payroll.reload() }}>Refresh queue</button>
    </div>
    <div className="dashboard-queue-filters">
      <div className="btn-row" role="group" aria-label="Workflow filter">
        {[['all', 'All'], ...(importWork || payrollWork ? [['work', 'My work']] : []), ...(review ? [['review', 'Approvals']] : []), ...(finalize ? [['finalize', 'Finalization']] : [])].map(([value, label]) =>
          <button type="button" className="btn ghost sm" key={value} aria-pressed={phase === value} onClick={() => changeFilter(setPhase, value)}>{label}{count(item => value === 'all' || item.kind === value)}</button>)}
      </div>
      <div className="btn-row" role="group" aria-label="Record type filter">
        {[['all', 'All types'], ['Import', 'Import'], ['Payroll', 'Payroll']].map(([value, label]) =>
          <button type="button" className="btn ghost sm" key={value} aria-pressed={type === value} onClick={() => changeFilter(setType, value)}>{label}{count(item => value === 'all' || item.type === value)}</button>)}
      </div>
    </div>
    <div className="panel-body">
      {imports.error && <ErrorState title="Couldn’t load import jobs" description={imports.error} onRetry={imports.reload} />}
      {payroll.error && <ErrorState title="Couldn’t load payroll batches" description={payroll.error} onRetry={payroll.reload} />}
      {(imports.loading || payroll.loading) && <div aria-label="Loading work queue"><LoadingState rows={2} /></div>}
      {!incomplete && !filtered.length && <p className="dashboard-queue-empty" role="status">No items pending{phase !== 'all' || type !== 'all' ? ' for these filters' : ''}.</p>}
      <ol className="dashboard-work-items" aria-label="Work items">
        {pages.paged.map(item => <WorkItem key={`${item.type}-${item.id}-${item.kind}`} {...{ item, user, onNavigate, finalizerView }} />)}
      </ol>
      {filtered.length > 10 && <Pagination {...pages} onChange={pages.setPage} />}
    </div>
  </section>
}

function priority(record) {
  if (['REJECTED', 'REOPENED'].includes(record.status)) return 0
  if (record.errorRows > 0 || ['DRAFT', 'HAS_ERRORS', 'FAILED'].includes(record.status)) return 1
  if (record.status === 'VALIDATED') return 2
  return 3
}

function WorkItem({ item, user, onNavigate, finalizerView }) {
  const { record, kind, type, id } = item
  const payroll = type === 'Payroll'
  const needsDecision = ['APPROVED', 'REJECTED', 'REOPENED'].includes(record.status)
  const detail = useLoader(async () => {
    if (!payroll) return { workflow: await importApi.workflow(id), errors: [] }
    const requests = [payrollApi.getBatchSummary(id), payrollApi.readiness(id), ...(needsDecision ? [payrollApi.approvals(id)] : [])]
    const results = await Promise.allSettled(requests)
    return { summary: results[0].status === 'fulfilled' ? results[0].value : null,
      readiness: results[1].status === 'fulfilled' ? results[1].value : null,
      history: results[2]?.status === 'fulfilled' ? results[2].value : [],
      errors: results.flatMap(result => result.status === 'rejected' ? [friendlyError(result.reason)] : []) }
  }, [id, user.activeAssignmentId, record.status], { enabled: payroll || needsDecision })
  const current = { ...record, ...detail.data?.summary }
  const readiness = detail.data?.readiness
  const workflow = { ...record.workflow, ...detail.data?.workflow }
  const history = [...(detail.data?.history || [])].sort((a, b) => String(b.actedAt).localeCompare(String(a.actedAt)))
  const approval = history.find(event => event.action === 'APPROVE')
  const rejection = history.find(event => event.action === 'REJECT')
  const returned = ['REJECTED', 'REOPENED'].includes(current.status)
  const remarks = payroll ? rejection?.remarks : workflow.rejectionReason
  const approver = payroll ? approval?.actedByName || current.checkerName : workflow.approvedByName
  const approvedAt = payroll ? approval?.actedAt : workflow.approvedAt
  const error = detail.error || detail.data?.errors.join('; ') || (!payroll && kind === 'finalize' && !record.workflow ? 'Finalization identity details are unavailable. Check the import record.' : '')
  const next = payroll
    ? returned ? 'Returned \u00b7 Correct and resubmit' : current.status === 'APPROVED' ? 'Approved · Finalization pending' : isAwaitingApproval(current.status) ? 'Awaiting approval' : readiness?.issues.length ? 'Resolve blocking exceptions' : readiness?.readyToSubmit ? 'Ready to submit' : 'Verify and review'
    : importNextAction(record)
  const nextActor = current.status === 'APPROVED' ? 'Eligible finalizer' : kind === 'review' || isAwaitingApproval(current.status) ? 'Approving Authority' : 'Payroll Operator'
  const decision = payroll ? ['APPROVED', 'REJECTED'].includes(current.status) ? current.checkerName || 'Reviewer not provided' : 'No decision recorded'
    : (record.status === 'APPROVED' ? workflow.approvedByName || workflow.lastActorName : workflow.lastActorName) || 'Last actor not provided'
  const action = kind === 'finalize' ? error ? `Check ${type.toLowerCase()} details` : finalizerView ? payroll ? 'Finalize & lock payroll' : 'Import approved data' : 'Review finalization' : kind === 'review' ? payroll ? 'Review batch' : 'Review job' : payroll ? 'Resume batch' : 'Resume job'
  const actionLabel = kind === 'finalize' ? `${action === 'Review finalization' ? `Review ${type.toLowerCase()} finalization` : action} #${id}` : `${action} #${id}`
  const scope = payroll ? [current.wingName, current.divisionName].filter(Boolean).join(' / ') : workflow.scopeLabel
  const period = payroll ? current.periodLabel : workflow.periodStart ? `${workflow.periodStart} - ${workflow.periodEnd || workflow.periodStart}` : 'Period not specified'
  const route = payroll ? kind === 'review' ? `approvals?batchId=${id}` : `payroll?batchId=${id}&periodId=${current.periodId}&divisionId=${current.divisionId}` : `imports?jobId=${id}`
  return <li><article className="dashboard-work-item" aria-label={`${type} #${id}`}>
    <div className="dashboard-work-item-title"><span className="dashboard-record-type">{type}</span><h3>{payroll ? 'Batch' : 'Job'} #{id}</h3>{!payroll && <span className="inline-meta">{record.fileName}</span>}</div>
    <div className="dashboard-work-item-state"><StatusChip value={current.status} /><strong>{next}</strong></div>
    <dl>
      <div><dt>Period / division</dt><dd>{period}<span>{scope || assignmentScope(user.activeAssignment)}</span></dd></div>
      <div><dt>{finalizerView && current.status === 'APPROVED' ? 'Approved by' : payroll ? kind === 'review' ? 'Submitter' : 'Raised by / last decision' : 'Submitter / last action'}</dt><dd>{finalizerView && current.status === 'APPROVED' ? <>{approver || 'Approver not recorded'}{approvedAt ? <time dateTime={approvedAt}>{formatDateTime(approvedAt)}</time> : <span>{detail.loading ? 'Loading approval time…' : error ? 'Approval time unavailable' : 'Approval time not recorded'}</span>}</> : <>{payroll ? kind === 'review' ? current.submittedByName || 'Submitter not recorded' : current.makerName || `User #${current.makerId}` : workflow.submittedByName || workflow.uploadedByName || `User #${record.uploadedBy}`}<span>{payroll && kind === 'review' ? `Raised by: ${current.makerName || `User #${current.makerId}`}` : `Last: ${decision}`}</span>{workflow.lastActedAt && <time dateTime={workflow.lastActedAt}>{formatDateTime(workflow.lastActedAt)}</time>}</>}</dd></div>
      <div><dt>Next actor</dt><dd>{nextActor}<span>Waiting: {timeWaiting(record.submittedAt || record.uploadedAt || record.createdAt)}</span></dd></div>
      <div><dt>Validation</dt><dd>{payroll ? detail.loading ? 'Loading readiness…' : readiness ? readiness.issues.length ? readiness.issues.join('; ') : `${readiness.verifiedTransactions} / ${readiness.totalTransactions} verified` : 'Readiness unavailable' : `${record.validRows ?? '—'} valid / ${record.errorRows ?? '—'} errors`}</dd></div>
    </dl>
    {returned && <div className="dashboard-reviewer-remarks"><strong>Reviewer remarks</strong><p>{detail.loading ? 'Loading reviewer remarks…' : remarks || (error ? 'Reviewer remarks unavailable' : 'No reviewer remarks recorded')}</p></div>}
    {error && <Alert kind="error" title="Some work item details could not be loaded">{error}{(payroll || needsDecision) && <button className="btn ghost sm" type="button" onClick={detail.reload}>Retry item #{id}</button>}</Alert>}
    <div className="dashboard-work-item-action"><button type="button" className="btn ghost" aria-label={actionLabel} onClick={() => onNavigate(route)}>{action}</button></div>
  </article></li>
}
