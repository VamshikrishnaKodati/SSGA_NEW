import { useEffect, useState } from 'react'
import { importApi, payrollApi, statementApi } from '../services/api.js'
import { workflowNotifications } from './workflowNotifications.js'

const EMPTY = { items: [], loading: true, failed: false }

export function useWorkflowNotifications(user, ability, enabled, onSessionExpired) {
  const scope = String(user.userId) + ':' + String(user.activeAssignmentId)
  const [snapshot, setSnapshot] = useState(null)
  const [revision, setRevision] = useState(0)

  useEffect(() => {
    if (!enabled) return
    let active = true
    let timer
    const controller = new AbortController()
    const actor = { id: user.userId, canApprove: ability.has('payroll.approve'), canFinalize: ability.has('payroll.finalize') }
    const sources = []
    if (actor.canApprove || actor.canFinalize || ability.hasAny('import.manage', 'salary.manage', 'payroll.prepare', 'payroll.submit')) {
      sources.push(['import', () => importApi.listJobs({ signal: controller.signal })])
    }
    if (actor.canApprove || actor.canFinalize || ability.hasAny('payroll.prepare', 'payroll.submit')) {
      sources.push(['payroll', () => payrollApi.listBatches(undefined, { signal: controller.signal })])
    }
    if (ability.has('payslip.view_self') && !ability.has('statement.view')) {
      sources.push(['statement', () => statementApi.list({}, { signal: controller.signal })])
    }

    async function refresh() {
      const results = await Promise.allSettled(sources.map(([, request]) => request()))
      if (!active) return
      if (results.some(result => result.status === 'rejected' && result.reason?.status === 401)) {
        onSessionExpired?.()
        return
      }
      const items = results.flatMap((result, index) => result.status === 'fulfilled'
        ? workflowNotifications(sources[index][0], Array.isArray(result.value) ? result.value : [], actor)
        : [])
      items.sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')))
      setSnapshot({ scope, items, loading: false, failed: results.some(result => result.status === 'rejected') })
      timer = window.setTimeout(refresh, 60000)
    }

    refresh()
    return () => {
      active = false
      controller.abort()
      window.clearTimeout(timer)
    }
  }, [user.userId, scope, ability, enabled, revision, onSessionExpired])

  return {
    ...(enabled && snapshot?.scope === scope ? snapshot : EMPTY),
    reload: () => setRevision(value => value + 1),
  }
}
