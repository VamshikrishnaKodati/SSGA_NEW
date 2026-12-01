export function workflowNotifications(source, rows, actor) {
  return rows.flatMap(row => {
    if (source === 'statement') {
      if (row.status !== 'ISSUED') return []
      return [{ id: 'statement-' + row.id, title: 'Salary statement issued',
        detail: row.statementNo, date: row.issuedAt, route: 'statements', action: 'View statements' }]
    }

    const mine = row.submittedBy != null && String(row.submittedBy) === String(actor.id)
    const uploaded = row.uploadedBy != null && String(row.uploadedBy) === String(actor.id)
    const isImport = source === 'import'
    const pending = isImport ? row.status === 'AWAITING_APPROVAL' : ['SUBMITTED', 'UNDER_REVIEW'].includes(row.status)
    const returned = isImport ? row.returnedForCorrection === true : row.status === 'REJECTED'
    const label = isImport ? 'Import job #' + row.jobId : 'Payroll batch #' + row.batchId
    const detail = isImport ? row.fileName : row.periodLabel
    const date = row.submittedAt

    if (pending && actor.canApprove && !mine && !uploaded) {
      return [{ id: label, title: label + ' awaiting approval', detail, date,
        route: 'approvals', action: 'Open approval inbox', actionable: true }]
    }
    if (returned && (mine || uploaded)) {
      return [{ id: label, title: label + ' returned', detail, date: row.rejectedAt,
        route: isImport ? 'imports' : 'payroll', action: 'View returned work', actionable: true }]
    }
    return []
  })
}
