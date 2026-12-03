import { useMemo, useState } from 'react'
import { employeeApi, periodApi, reportApi, payrollApi, divisionApi, saveBlob } from '../services/api.js'
import AdminDashboardAnalytics from './AdminDashboardAnalytics.jsx'
import { useLoader } from '../lib/useLoader.js'
import { formatAmount, formatCompactCurrency, formatNumber, friendlyError } from '../lib/format.js'
import {
  Alert,
  DataTable,
  ErrorState,
  Icon,
  LoadingState,
  PageHeader,
  SelectField,
  StatusChip,
  Unavailable,
} from '../components/ui.jsx'

const TABS = [
  { id: 'division', label: 'Division-wise' },
  { id: 'wing', label: 'Wing-wise' },
  { id: 'organization', label: 'Organization-wide' },
  { id: 'employee', label: 'Employee-wise' },
  { id: 'salary', label: 'Salary history' },
  { id: 'monthly', label: 'Monthly comparisons' },
]

const STATUS_OPTIONS = [
  { value: 'DRAFT', label: 'Draft' },
  { value: 'SUBMITTED', label: 'Submitted' },
  { value: 'APPROVED', label: 'Approved' },
  { value: 'FINALIZED', label: 'Finalized' },
]

export default function Reports({ ability, onSessionExpired, onNavigate, compact = false }) {
  const [tab, setTab] = useState('division')
  const [periodFilter, setPeriodFilter] = useState('')
  const [statusFilter, setStatusFilter] = useState('')
  const [error, setError] = useState('')

  const canFilterPeriod = ability.hasAny('payroll.view', 'payroll.prepare', 'report.view')
  const canExport = ability.has('export.download')

  const periods = useLoader(() => periodApi.list(), [], { enabled: canFilterPeriod })

  const periodOptions = (periods.data || []).map((period) => ({ value: String(period.id), label: period.label }))

  return (
    <>
      {!compact && <PageHeader
        title="Reports"
        subtitle="Payroll and salary reporting across your organizational scope"
        breadcrumbs={['Insights', 'Reports']}
      />}

      <section className="panel">
        <div className="tabs">
          {[...TABS, ...(!compact ? [{ id: 'analytics', label: 'Analytics' }] : [])].map((entry) => (
            <button key={entry.id} type="button" className={`tab${tab === entry.id ? ' active' : ''}`} onClick={() => setTab(entry.id)}>
              {entry.label}
            </button>
          ))}
        </div>

        {(tab === 'division' || tab === 'wing' || tab === 'organization') && (
          <div className="toolbar">
            <SelectField
              label="Period"
              value={periodFilter}
              onChange={setPeriodFilter}
              options={periodOptions}
              placeholder="All periods"
              disabled={!canFilterPeriod}
            />
            {!canFilterPeriod && (
              <span className="inline-meta"><Icon name="lock" size={12} /> Period filter is not available for your role</span>
            )}
            {tab === 'organization' && (
              <SelectField label="Batch status" value={statusFilter} onChange={setStatusFilter} options={STATUS_OPTIONS} placeholder="All statuses" />
            )}
          </div>
        )}

        <div className="panel-body">
          {error && <Alert kind="error">{error}</Alert>}

          {tab === 'analytics' && <AnalyticsReport {...{ ability, onSessionExpired, onNavigate }} />}
          {tab === 'division' && (
            <DivisionReport periodFilter={periodFilter} showComparison={!compact} canExport={canExport} onError={setError} />
          )}
          {tab === 'wing' && (
            <WingReport periodFilter={periodFilter} canExport={canExport} onError={setError} />
          )}
          {tab === 'organization' && (
            <OrganizationReport periodFilter={periodFilter} statusFilter={statusFilter} canExport={canExport} onError={setError} />
          )}
          {tab === 'employee' && (
            <EmployeeReport ability={ability} onSessionExpired={onSessionExpired} onError={setError} />
          )}
          {tab === 'salary' && <SalaryHistoryReport />}
          {tab === 'monthly' && <MonthlyReport periods={periods.data || []} periodsError={periods.error} canExport={canExport} onError={setError} />}
        </div>
      </section>
    </>
  )
}

function AnalyticsReport({ ability, onSessionExpired, onNavigate }) {
  const resource = useLoader(async () => {
    const payrollRead = ability.hasAny('payroll.view', 'payroll.prepare', 'payroll.verify', 'payroll.submit', 'payroll.approve', 'payroll.finalize', 'payroll.reopen')
    const requests = [
      ['employees', ability.has('employee.view'), () => employeeApi.list()],
      ['divisions', payrollRead || ability.has('division.view'), () => divisionApi.myScope()],
      ['batches', payrollRead, () => payrollApi.listBatches()],
      ['periods', payrollRead, () => periodApi.list()],
    ].filter(([, enabled]) => enabled)
    const results = await Promise.allSettled(requests.map(([, , load]) => load()))
    const data = { loadErrors: {} }
    results.forEach((result, index) => {
      const key = requests[index][0]
      if (result.status === 'fulfilled') data[key] = result.value
      else {
        if (result.reason?.status === 401) onSessionExpired?.()
        data.loadErrors[key] = friendlyError(result.reason)
      }
    })
    return data
  }, [ability.authorities])
  if (resource.loading) return <LoadingState rows={4} />
  if (resource.error) return <ErrorState description={resource.error} onRetry={resource.reload} />
  return <>
    {Object.keys(resource.data.loadErrors).length > 0 && <ErrorState title="Some analytics could not be loaded" description="Unavailable data is excluded from the charts. Retry to refresh your scoped data." onRetry={resource.reload} />}
    <AdminDashboardAnalytics data={resource.data} ability={ability} onNavigate={onNavigate} />
  </>
}

function TotalsFooter({ rows }) {
  const labels = { employeeCount: 'Employees', gross: 'Gross', deductions: 'Deductions', net: 'Net' }
  const totals = Object.fromEntries(Object.keys(labels).map(key => [key,
    rows.every(row => row[key] != null && Number.isFinite(Number(row[key])))
      ? rows.reduce((sum, row) => sum + Math.round(Number(row[key]) * 100), 0) / 100 : null,
  ]))
  return <div className="totals-row" aria-label="Report totals">{Object.entries(labels).map(([key, label]) => <div key={key}>
    <span>{label}</span><strong>{totals[key] == null ? 'Unavailable' : key === 'employeeCount' ? formatNumber(totals[key]) : formatAmount(totals[key])}</strong>
  </div>)}</div>
}

function DivisionReport({ periodFilter, canExport, onError, showComparison = true }) {
  const summary = useLoader(() => reportApi.divisionSummary(periodFilter || undefined), [periodFilter])
  const [exporting, setExporting] = useState(false)

  async function exportCsv() {
    onError('')
    setExporting(true)

    try {
      const blob = await reportApi.downloadDivisionSummary(periodFilter || undefined)
      saveBlob(blob, 'division-summary.csv')
    } catch (requestError) {
      onError(friendlyError(requestError))
    } finally {
      setExporting(false)
    }
  }

  if (summary.loading) return <LoadingState rows={5} />
  if (summary.error) return <Alert kind="error">{summary.error}</Alert>

  return (
    <>
      <div className="panel-head" style={{ border: 'none', paddingTop: 0 }}>
        <div>
          <h3>Division totals</h3>
          <p>Finalized payroll totals per division in your scope</p>
        </div>
        {canExport && (
          <button type="button" className="btn ghost sm" onClick={exportCsv} disabled={exporting}>
            <Icon name="down" size={13} /> {exporting ? 'Preparing…' : 'Export CSV'}
          </button>
        )}
      </div>

      {showComparison && <EarningsComparison rows={summary.data || []} />}
      <DataTable
        columns={[
          { key: 'wingName', label: 'Wing', render: (row) => row.wingName || '—' },
          { key: 'divisionName', label: 'Division', render: (row) => <span className="cell-primary">{row.divisionName}</span> },
          { key: 'employeeCount', label: 'Employees', align: 'right', render: (row) => formatNumber(row.employeeCount) },
          { key: 'gross', label: 'Gross', align: 'right', render: (row) => formatAmount(row.gross) },
          { key: 'deductions', label: 'Deductions', align: 'right', render: (row) => formatAmount(row.deductions) },
          { key: 'net', label: 'Net', align: 'right', render: (row) => formatAmount(row.net) },
        ]}
        rows={summary.data || []}
        rowKey={(row) => row.divisionId}
        footer={summary.data?.length ? <TotalsFooter rows={summary.data} /> : null}
        emptyTitle="No finalized payroll"
        emptyDescription="No finalized payroll is available for the selected scope and period"
      />
    </>
  )
}

function WingReport({ periodFilter, canExport, onError }) {
  const summary = useLoader(() => reportApi.divisionSummary(periodFilter || undefined), [periodFilter])
  const [exporting, setExporting] = useState(false)

  const wings = useMemo(() => {
    const map = new Map()
    ;(summary.data || []).forEach((row) => {
      const key = row.wingName || 'Unassigned'
      if (!map.has(key)) {
        map.set(key, { wing: key, employeeCount: 0, gross: 0, deductions: 0, net: 0, divisionCount: 0 })
      }
      const entry = map.get(key)
      entry.employeeCount += Number(row.employeeCount || 0)
      entry.gross += Number(row.gross || 0)
      entry.deductions += Number(row.deductions || 0)
      entry.net += Number(row.net || 0)
      entry.divisionCount += 1
    })
    return [...map.values()].sort((a, b) => b.net - a.net)
  }, [summary.data])

  async function exportCsv() {
    onError('')
    setExporting(true)

    try {
      const blob = await reportApi.downloadDivisionSummary(periodFilter || undefined)
      saveBlob(blob, 'division-summary.csv')
    } catch (requestError) {
      onError(friendlyError(requestError))
    } finally {
      setExporting(false)
    }
  }

  if (summary.loading) return <LoadingState rows={4} />
  if (summary.error) return <Alert kind="error">{summary.error}</Alert>

  return (
    <>
      <div className="panel-head" style={{ border: 'none', paddingTop: 0 }}>
        <div>
          <h3>Wing totals</h3>
          <p>Division figures aggregated by wing</p>
        </div>
        {canExport && (
          <button type="button" className="btn ghost sm" onClick={exportCsv} disabled={exporting}>
            <Icon name="down" size={13} /> Export CSV (divisions)
          </button>
        )}
      </div>

      <DataTable
        columns={[
          { key: 'wing', label: 'Wing', render: (row) => <span className="cell-primary">{row.wing}</span> },
          { key: 'divisionCount', label: 'Divisions', align: 'right', render: (row) => formatNumber(row.divisionCount) },
          { key: 'employeeCount', label: 'Employees', align: 'right', render: (row) => formatNumber(row.employeeCount) },
          { key: 'gross', label: 'Gross', align: 'right', render: (row) => formatAmount(row.gross) },
          { key: 'deductions', label: 'Deductions', align: 'right', render: (row) => formatAmount(row.deductions) },
          { key: 'net', label: 'Net', align: 'right', render: (row) => formatAmount(row.net) },
        ]}
        rows={wings}
        rowKey={(row) => row.wing}
        emptyTitle="No wing totals"
        emptyDescription="No finalized payroll is available to aggregate by wing"
      />
    </>
  )
}

function OrganizationReport({ periodFilter, statusFilter, canExport, onError }) {
  const summary = useLoader(
    () => reportApi.payrollSummary(periodFilter || undefined, statusFilter || undefined),
    [periodFilter, statusFilter],
  )
  const [exporting, setExporting] = useState(false)

  async function exportCsv() {
    onError('')
    setExporting(true)

    try {
      const blob = await reportApi.downloadPayrollSummary(periodFilter || undefined, statusFilter || undefined)
      saveBlob(blob, 'payroll-summary.csv')
    } catch (requestError) {
      onError(friendlyError(requestError))
    } finally {
      setExporting(false)
    }
  }

  if (summary.loading) return <LoadingState rows={5} />
  if (summary.error) return <Alert kind="error">{summary.error}</Alert>

  const data = summary.data
  const divisions = data?.divisions || []
  const totals = data?.totals

  return (
    <>
      <div className="panel-head" style={{ border: 'none', paddingTop: 0 }}>
        <div>
          <h3>Organization totals</h3>
          <p>{data?.periodLabel ? `Period ${data.periodLabel}` : 'All periods'}{data?.statusFilter ? ` · status ${data.statusFilter}` : ''}</p>
        </div>
        {canExport && (
          <button type="button" className="btn ghost sm" onClick={exportCsv} disabled={exporting}>
            <Icon name="down" size={13} /> Export CSV
          </button>
        )}
      </div>

      {totals && (
        <div className="kpi-strip" style={{ marginBottom: 14 }}>
          <div className="kpi">
            <div className="kpi-label">Employees</div>
            <div className="kpi-value">{formatNumber(totals.employeeCount)}</div>
          </div>
          <div className="kpi">
            <div className="kpi-label">Gross</div>
            <div className="kpi-value">{formatCompactCurrency(totals.gross)}</div>
          </div>
          <div className="kpi">
            <div className="kpi-label">Deductions</div>
            <div className="kpi-value">{formatCompactCurrency(totals.deductions)}</div>
          </div>
          <div className="kpi">
            <div className="kpi-label">Net</div>
            <div className="kpi-value">{formatCompactCurrency(totals.net)}</div>
          </div>
        </div>
      )}

      <DataTable
        columns={[
          { key: 'wingName', label: 'Wing', render: (row) => row.wingName || '—' },
          { key: 'divisionName', label: 'Division', render: (row) => <span className="cell-primary">{row.divisionName}</span> },
          { key: 'employeeCount', label: 'Employees', align: 'right', render: (row) => formatNumber(row.employeeCount) },
          { key: 'gross', label: 'Gross', align: 'right', render: (row) => formatAmount(row.gross) },
          { key: 'deductions', label: 'Deductions', align: 'right', render: (row) => formatAmount(row.deductions) },
          { key: 'net', label: 'Net', align: 'right', render: (row) => formatAmount(row.net) },
        ]}
        rows={divisions}
        rowKey={(row) => row.divisionId}
        emptyTitle="No summary available"
        emptyDescription="No payroll matches the selected period and status in your scope"
      />
    </>
  )
}

function EmployeeReport({ ability, onSessionExpired, onError }) {
  const canListEmployees = ability.has('employee.view')
  const [employeeId, setEmployeeId] = useState('')
  const [history, setHistory] = useState(null)
  const [loading, setLoading] = useState(false)

  const employees = useLoader(() => employeeApi.list(), [], { enabled: canListEmployees })

  async function load(event) {
    event.preventDefault()
    onError('')
    setHistory(null)

    if (!employeeId) {
      onError('Select or enter an employee to view their salary report.')
      return
    }

    setLoading(true)

    try {
      setHistory(await reportApi.employeeHistory(Number(employeeId)))
    } catch (requestError) {
      if (requestError?.status === 401 && onSessionExpired) onSessionExpired()
      onError(friendlyError(requestError))
    } finally {
      setLoading(false)
    }
  }

  return (
    <>
      <div className="panel-head" style={{ border: 'none', paddingTop: 0 }}>
        <div>
          <h3>Employee salary history</h3>
          <p>Per-period gross, deductions and net for a single employee</p>
        </div>
      </div>

      <form className="inline-form" onSubmit={load}>
        <label className="field grow">
          <span>Employee</span>
          {canListEmployees ? (
            <select value={employeeId} onChange={(event) => setEmployeeId(event.target.value)}>
              <option value="">Select employee</option>
              {(employees.data || []).map((employee) => (
                <option key={employee.id} value={employee.id}>{employee.employeeCode} · {employee.name}</option>
              ))}
            </select>
          ) : (
            <input type="number" min="1" value={employeeId} onChange={(event) => setEmployeeId(event.target.value)} placeholder="Employee id" />
          )}
        </label>
          {!canListEmployees && <span className="inline-meta">Employee lookup is not available for your role; enter an ID instead.</span>}
        <button type="submit" className="btn" disabled={loading || !employeeId}>
          {loading ? 'Loading…' : 'View report'}
        </button>
      </form>

      {loading && <LoadingState rows={4} />}

      {history && (
        <div style={{ marginTop: 14 }}>
          <h4 style={{ fontSize: 13, margin: '0 0 8px' }}>{history.employeeCode} · {history.name}</h4>
          <DataTable
            columns={[
              { key: 'period', label: 'Period' },
              { key: 'recordSource', label: 'Record', render: (row) => row.recordSource === 'IMPORTED_HISTORY' ? 'Imported history' : 'Payroll batch' },
              { key: 'componentName', label: 'Component', render: (row) => row.componentName || row.componentCode || '—' },
              { key: 'amount', label: 'Recorded amount', align: 'right', render: (row) => formatAmount(row.amount) },
              { key: 'status', label: 'Status', render: (row) => row.recordSource === 'IMPORTED_HISTORY' ? (row.sourceStatus || 'Not provided') : <StatusChip value={row.batchStatus} /> },
              { key: 'gross', label: 'Gross', align: 'right', render: (row) => formatAmount(row.gross) },
              { key: 'deductions', label: 'Deductions', align: 'right', render: (row) => formatAmount(row.deductions) },
              { key: 'net', label: 'Net', align: 'right', render: (row) => formatAmount(row.net) },
            ]}
            rows={history.rows || []}
            rowKey={(row) => `${row.recordSource}-${row.recordId}`}
            emptyTitle="No salary history"
            emptyDescription="No payroll history is available for this employee"
          />
        </div>
      )}
    </>
  )
}

function SalaryHistoryReport() {
  return (
    <Unavailable
      title="Employee salary revision history is not available"
      description="Revision history is not available in this console. Per-period salary figures remain available under the Employee-wise report."
    />
  )
}

function EarningsComparison({ rows }) {
  const maximum = Math.max(1, ...rows.flatMap(row => [Number(row.gross) || 0, Number(row.deductions) || 0]))
  if (!rows.length) return null
  return <section aria-label="Earnings vs deductions" className="section-gap">
    <h3>Earnings vs deductions</h3><p>Finalized payroll. Exact values are in the table below; missing values are unavailable.</p>
    {rows.map(row => <div key={row.divisionId} className="report-comparison">
      <strong>{row.divisionName}</strong>
      {[['gross', 'Earnings'], ['deductions', 'Deductions']].map(([key, label]) => <div key={key} className="report-comparison-series">
        <span>{label}</span><div className={`report-comparison-bar ${key}`} role="img" aria-label={`${row.divisionName} ${label}: ${row[key] == null ? 'Unavailable' : '\u20b9' + formatAmount(row[key])}`}
          title={`${label}: ${row[key] == null ? 'Unavailable' : '\u20b9' + formatAmount(row[key])}`} style={{ width: `${100 * (Number(row[key]) || 0) / maximum}%` }} />
        <span>{row[key] == null ? 'Unavailable' : '\u20b9' + formatAmount(row[key])}</span>
      </div>)}
    </div>)}
  </section>
}

function MonthlyReport({ periods, periodsError, canExport, onError }) {
  const recent = [...periods].sort((a, b) => String(b.startDate).localeCompare(String(a.startDate))).slice(0, 6)
  const history = useLoader(() => Promise.all(recent.map(async period => ({ period, rows: await reportApi.divisionSummary(period.id) }))), [recent.map(period => period.id)])
  if (periodsError || history.error) return <Alert kind="error">{periodsError || history.error}</Alert>
  if (history.loading) return <LoadingState rows={4} />
  const rows = (history.data || []).map(({ period, rows }) => ({ periodId: period.id, label: period.label,
    available: rows.length > 0,
    ...Object.fromEntries(['gross', 'deductions', 'net'].map(key => [key,
      rows.every(row => row[key] != null && Number.isFinite(Number(row[key])))
        ? rows.reduce((sum, row) => sum + Math.round(Number(row[key]) * 100), 0) / 100 : null,
    ])),
  }))
  return <section aria-label="Recent period reports"><h3>Recent period reports</h3><p>Last six authorized periods; totals cover finalized payroll in your scope. No finalized data is distinct from zero.</p>
    <DataTable rows={rows} rowKey={row => row.periodId} columns={[{ key: 'label', label: 'Period' },
      ...['gross', 'deductions', 'net'].map(key => ({ key, label: key, render: row => row.available ? row[key] == null ? 'Unavailable' : '\u20b9' + formatAmount(row[key]) : 'No finalized data' })),
      { key: 'export', label: 'Export', render: row => canExport && row.available && <button type="button" className="btn ghost sm" onClick={async () => {
        try { saveBlob(await reportApi.downloadDivisionSummary(row.periodId), `division-summary-${row.label}.csv`) } catch (error) { onError(friendlyError(error)) }
      }}>Export CSV</button> },
    ]} emptyTitle="No authorized payroll periods" />
  </section>
}
