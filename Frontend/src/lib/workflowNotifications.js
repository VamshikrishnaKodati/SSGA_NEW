export function workflowNotifications(source, rows, actor) {
  return rows.flatMap(row => {
    if (source === 'statement') {
      if (row.status !== 'ISSUED') return []
      return [{ id: 'statement-' + row.id, title: 'Salary statement issued',
        detail: row.statementNo, date: row.generatedAt || row.issuedAt, route: 'statements', action: 'View statements' }]
    }

    const owner = source === 'import' ? row.submittedBy : row.makerId
    const mine = owner != null && String(owner) === String(actor.id)
    const uploaded = row.uploadedBy != null && String(row.uploadedBy) === String(actor.id)
    const isImport = source === 'import'
    const pending = isImport ? row.status === 'AWAITING_APPROVAL' : ['SUBMITTED', 'UNDER_REVIEW'].includes(row.status)
    const returned = isImport ? (row.returnedForCorrection === true || row.status === 'REJECTED') : row.status === 'REJECTED'
    const label = isImport ? 'Import job #' + row.jobId : 'Payroll batch #' + row.batchId
    const detail = isImport ? row.fileName : row.periodLabel
    const date = row.submittedAt || row.workflow?.lastActedAt
    const route = isImport ? `imports?jobId=${row.jobId}` : `payroll?batchId=${row.batchId}&periodId=${row.periodId}&divisionId=${row.divisionId}`
    const reviewer = isImport ? row.workflow?.approvedBy : row.checkerId
    if (row.status === 'APPROVED' && actor.canFinalize && !mine && !uploaded && String(reviewer) !== String(actor.id)) {
      return [{ id: label, title: label + ' approved \u00b7 Finalization pending', detail, date, route,
        action: isImport ? 'Import approved data' : 'Review payroll finalization', actionable: true }]
    }
    if (row.status === 'APPROVED' && (mine || uploaded)) return [{ id: label, title: label + ' approved', detail, date, route, action: 'View approved work' }]

    if (pending && actor.canApprove && !mine && !uploaded) {
      return [{ id: label, title: label + ' awaiting approval', detail, date,
        route: 'approvals', action: 'Open approval inbox', actionable: true }]
    }
    if (returned && (mine || uploaded)) {
      return [{ id: label, title: label + ' returned', detail, date: row.rejectedAt || row.workflow?.lastActedAt,
        route, action: 'View returned work', actionable: true }]
    }
    return []
  })
}
