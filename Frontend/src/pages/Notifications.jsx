import { Alert, EmptyState, LoadingState, PageHeader } from '../components/ui.jsx'
import { formatDateTime } from '../lib/format.js'

export default function Notifications({ notifications, onNavigate }) {
  const { items, loading, failed, reload } = notifications
  return (
    <>
      <PageHeader
        title="Notifications"
        subtitle="Workflow updates for your active role and scope"
        breadcrumbs={['Notifications']}
      />
      <section className="panel">
        <div className="panel-body">
          <button type="button" className="btn" onClick={reload}>Refresh notifications</button>
          {loading && <LoadingState />}
          {failed && <Alert kind="warning">Some updates could not be loaded. Use Refresh notifications to try again.</Alert>}
          {!loading && !failed && !items.length && (
            <EmptyState title="No workflow updates" description="Pending approvals, returned work, and your issued statements appear here." icon="bell" />
          )}
          {items.length > 0 && (
            <ul>
              {items.map(item => (
                <li key={item.id}>
                  <strong>{item.title}</strong>
                  <p>{[item.detail, item.date && formatDateTime(item.date)].filter(Boolean).join(' · ')}</p>
                  <button type="button" className="btn" onClick={() => onNavigate(item.route)}>{item.action}</button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>
    </>
  )
}
