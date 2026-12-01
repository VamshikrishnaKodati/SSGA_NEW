import { importApi, payrollApi } from '../services/api.js'
import { useLoader } from '../lib/useLoader.js'
import { assignmentScope, importNextAction, importQueue, payrollQueue, timeWaiting } from '../lib/dashboardWork.js'
import { formatDateTime } from '../lib/format.js'
import { isAwaitingApproval } from '../lib/approvalInbox.js'
import { DataTable, EmptyState, ErrorState, LoadingState, StatusChip } from '../components/ui.jsx'

function Queue({ title, resource, children, emptyTitle = 'No items pending', onOpen }) {
  return (
    <section className="panel section-gap dashboard-work-queue" aria-label={title} aria-live="polite">
      <div className="panel-head">
        <h2>{title}</h2>
        <div className="btn-row"><button className="btn ghost sm" type="button" onClick={resource.reload}>Refresh queue</button>{onOpen && <button className="btn ghost sm" type="button" onClick={onOpen}>Open workspace</button>}</div>
      </div>
      <div className="panel-body">
        {resource.loading ? <LoadingState rows={3} /> : resource.error ? (
          <ErrorState title="Couldn’t load this queue" description={resource.error} onRetry={resource.reload} />
        ) : resource.data.length === 0 ? <EmptyState title={emptyTitle} /> : children}
      </div>
    </section>
  )
}

function ImportQueue({ user, ability, onNavigate, kind, title }) {
  const resource = useLoader(async () => {
    const jobs = await importApi.listJobs()
    if (kind === 'finalize' && jobs.some(job => job.status === 'APPROVED' && !job.workflow)) throw new Error('Finalization details are unavailable. Open the import workspace to check eligibility.')
    return importQueue(jobs, kind, user.userId, ability).slice(0, 10)
  }, [kind, user.activeAssignmentId])
  const rows = resource.data || []
  return (
    <Queue title={title} resource={resource} onOpen={() => onNavigate(kind === 'review' ? 'approvals' : 'imports')}>
      <DataTable rows={rows} rowKey={job => job.jobId} columns={[
        { key: 'jobId', label: 'Job', render: job => <><strong>#{job.jobId}</strong><small className="dashboard-row-detail">{job.fileName}</small><button className="btn ghost sm dashboard-record-link" type="button" aria-label={(kind === 'review' ? 'Review job #' : kind === 'finalize' ? 'Review finalization #' : 'Resume job #') + job.jobId} onClick={() => onNavigate(`imports?jobId=${job.jobId}`)}>{kind === 'review' ? 'Review job' : kind === 'finalize' ? 'Review finalization' : 'Resume job'}</button></> },
        { key: 'status', label: 'State / next action', render: job => <><StatusChip value={job.status} /><strong className="dashboard-row-detail">{importNextAction(job)}</strong><small className="dashboard-row-detail">{job.status === 'AWAITING_APPROVAL' ? `Next: ${job.approvers || 'Assigned Approving Authority'}` : job.status === 'APPROVED' ? 'Next: Eligible finalizer' : job.status === 'IMPORTING' ? 'Waiting for import to finish' : 'Next: Payroll Operator'}</small></> },
        { key: 'actor', label: 'Submitter / last action', render: job => <><span>{job.submittedBy != null ? job.workflow?.submittedByName || `User #${job.submittedBy}` : `Not submitted · ${job.workflow?.uploadedByName || `User #${job.uploadedBy}`}`}</span><small className="dashboard-row-detail">{job.workflow?.lastActorName ? `Last: ${job.workflow.lastActorName}` : job.workflow?.lastActorId != null ? `Last: User #${job.workflow.lastActorId}` : 'Last actor not provided'}</small>{job.workflow?.lastActedAt && <small className="dashboard-row-detail">{formatDateTime(job.workflow.lastActedAt)}</small>}</> },
        { key: 'scope', label: 'Period / scope', render: job => <>{job.workflow?.periodStart ? `${job.workflow.periodStart} – ${job.workflow.periodEnd || job.workflow.periodStart}` : 'Period not specified'}<small className="dashboard-row-detail">{job.workflow?.scopeLabel || `Visible in ${assignmentScope(user.activeAssignment)}`}</small></> },
        { key: 'validation', label: 'Validation / waiting', render: job => <>{job.validRows ?? 0} valid · {job.errorRows ?? 0} errors<small className="dashboard-row-detail">{timeWaiting(job.submittedAt || job.uploadedAt)}</small></> },
      ]} />
      {rows.length === 10 && <p className="inline-meta">Showing the 10 most recent matching jobs. Open the workspace for more.</p>}
    </Queue>
  )
}

function PayrollQueue({ user, ability, onNavigate, kind, title }) {
  const resource = useLoader(async () => {
    const batches = payrollQueue(await payrollApi.listBatches(), kind, user.userId, ability).slice(0, 10)
    return Promise.all(batches.map(async batch => {
      const [detail, readiness] = await Promise.all([payrollApi.getBatchSummary(batch.batchId), payrollApi.readiness(batch.batchId)])
      return { ...batch, ...detail, readiness }
    }))
  }, [kind, user.activeAssignmentId])
  const rows = resource.data || []
  return (
    <Queue title={title} resource={resource} onOpen={() => onNavigate(kind === 'review' ? 'approvals' : 'payroll')}>
      <DataTable rows={rows} rowKey={batch => batch.batchId} columns={[
        { key: 'batchId', label: 'Batch', render: batch => <><strong>#{batch.batchId}</strong><button className="btn ghost sm dashboard-record-link" type="button" aria-label={(kind === 'review' ? 'Review batch #' : kind === 'finalize' ? 'Review finalization #' : 'Resume batch #') + batch.batchId} onClick={() => onNavigate(`payroll?batchId=${batch.batchId}&periodId=${batch.periodId}&divisionId=${batch.divisionId}`)}>{kind === 'review' ? 'Review batch' : kind === 'finalize' ? 'Review finalization' : 'Resume batch'}</button></> },
        { key: 'status', label: 'State / next action', render: batch => <><StatusChip value={batch.status} /><strong className="dashboard-row-detail">{batch.status === 'APPROVED' ? 'Approved · Payroll finalization pending' : isAwaitingApproval(batch.status) ? 'Awaiting approval' : batch.readiness.issues.length ? 'Resolve blocking exceptions' : batch.readiness.readyToSubmit ? 'Ready to submit' : 'Verify and review'}</strong><small className="dashboard-row-detail">Next: {batch.status === 'APPROVED' ? 'Eligible finalizer' : isAwaitingApproval(batch.status) ? 'Approving Authority' : 'Payroll Operator'}</small></> },
        { key: 'actor', label: 'Raised by / last decision', render: batch => <>{batch.makerName || `User #${batch.makerId}`}<small className="dashboard-row-detail">{['APPROVED', 'REJECTED'].includes(batch.status) ? `Last decision: ${batch.checkerName || 'Reviewer not provided'}` : batch.status === 'SUBMITTED' ? 'Submission actor not provided' : 'Last action available in batch history'}</small></> },
        { key: 'scope', label: 'Period / scope', render: batch => <>{batch.periodLabel}<small className="dashboard-row-detail">{[batch.wingName, batch.divisionName].filter(Boolean).join(' / ') || assignmentScope(user.activeAssignment)}</small></> },
        { key: 'validation', label: 'Validation / waiting', render: batch => <>{batch.readiness.issues.length ? batch.readiness.issues.join('; ') : `${batch.readiness.verifiedTransactions} / ${batch.readiness.totalTransactions} verified`}<small className="dashboard-row-detail">{timeWaiting(batch.submittedAt || batch.createdAt)}</small></> },
      ]} />
    </Queue>
  )
}

export default function DashboardWorkQueues({ user, ability, onNavigate, operator = false }) {
  return (
    <>
      {operator && ability.hasAny('salary.manage', 'payroll.prepare', 'employee.create') && <ImportQueue title="My work · Import jobs" kind="work" {...{ user, ability, onNavigate }} />}
      {operator && ability.hasAny('payroll.prepare', 'payroll.verify', 'payroll.submit') && <PayrollQueue title="My work · Payroll batches" kind="work" {...{ user, ability, onNavigate }} />}
      {ability.has('payroll.approve') && <>
        <ImportQueue title="Import jobs awaiting approval" kind="review" {...{ user, ability, onNavigate }} />
        <PayrollQueue title="Payroll batches awaiting approval" kind="review" {...{ user, ability, onNavigate }} />
      </>}
      {ability.has('payroll.finalize') && <>
        <ImportQueue title="Import finalization pending" kind="finalize" {...{ user, ability, onNavigate }} />
        <PayrollQueue title="Payroll finalization pending" kind="finalize" {...{ user, ability, onNavigate }} />
      </>}
    </>
  )
}
