// Saved versions of the feed ranking, newest first, with who saved each one and why. Restoring a version saves it again
// as a new version (restore_feed_ranking), so a restore is itself on record and can be undone the same way.
import { useState } from 'react'
import { Button, Empty, Pill } from '../../../../components/ui'
import { theme } from '../../../../styles/theme'
import { AdminSection, Notice, timeAgo } from '../../ui'
import { useAdminMutation } from '../../hooks/useAdminQuery.js'
import ReasonDialog from './ReasonDialog.jsx'

export default function RankingHistory({ history, currentVersion, readOnlyReason, unavailable, migrationPending, onConflictReload }) {
  const { run, isPending } = useAdminMutation()
  const [restoring, setRestoring] = useState(null)
  const [conflict, setConflict] = useState(false)

  const restore = async (reason) => {
    const result = await run('restore_feed_ranking', { versionId: restoring.id, expectedVersion: currentVersion, reason }, {
      success: `Version ${restoring.id} restored. Members get it the next time their feed loads.`,
      invalidate: ['get_feed_ranking'],
      onError: (err) => {
        if (err?.status === 409) { setConflict(true); setRestoring(null); return true }
        return false
      },
    })
    if (result) setRestoring(null)
  }

  let body
  if (migrationPending) {
    body = <p style={{ margin: 0, fontSize: 13, color: theme.textLight }}>The version history starts once the database update is applied.</p>
  } else if (unavailable) {
    body = <Notice tone="danger" title="The version history could not be loaded.">Saving and restoring are switched off until it loads, because the current version is unknown. Use Refresh to try again.</Notice>
  } else if (!history.length) {
    body = <Empty title="No saved versions yet" description="The first save from this screen also records the configuration in effect before it, so it can be restored." />
  } else {
    body = (
      <ol style={{ listStyle: 'none', margin: 0, padding: 0 }} aria-label="Saved versions">
        {history.map((v) => {
          const current = v.id === currentVersion
          return (
            <li key={v.id} style={{ display: 'flex', flexWrap: 'wrap', gap: 12, alignItems: 'center', justifyContent: 'space-between', padding: '12px 0', borderBottom: `1px solid ${theme.hairline}` }}>
              <div style={{ flex: '1 1 260px', minWidth: 0 }}>
                <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', fontSize: 13.5, fontWeight: 600, color: theme.textDark }}>
                  Version {v.id}
                  {current && <Pill label="In effect" type="green" />}
                  {v.restored_from && <Pill label={`Restored from version ${v.restored_from}`} type="blue" />}
                </div>
                <div style={{ fontSize: 12.5, color: theme.textMid, marginTop: 2, overflowWrap: 'anywhere' }}>{v.reason}</div>
                <div style={{ fontSize: 12, color: theme.textLight, marginTop: 2 }}>
                  <time dateTime={v.created_at} title={new Date(v.created_at).toLocaleString()}>{timeAgo(v.created_at)}</time>
                  {' · '}{v.saved_by ? (v.saved_by_name || 'An admin') : 'Recorded automatically'}
                </div>
              </div>
              {!current && (
                <Button variant="secondary" size="sm" disabled={Boolean(readOnlyReason)} onClick={() => setRestoring(v)} aria-label={`Restore version ${v.id}`}>
                  Restore
                </Button>
              )}
            </li>
          )
        })}
      </ol>
    )
  }

  return (
    <AdminSection title="Version history" subtitle="The last 20 saved versions. Restoring one saves it again as the newest version.">
      {conflict && (
        <Notice tone="warning" title="Someone changed the feed ranking after you opened it." style={{ marginBottom: 12 }}
          action={<Button variant="secondary" size="sm" onClick={() => { setConflict(false); onConflictReload() }}>Load the latest version</Button>}>
          Nothing was restored. Check the latest version before restoring an older one.
        </Notice>
      )}
      {body}
      <ReasonDialog
        show={Boolean(restoring)}
        title={restoring ? `Restore version ${restoring.id}?` : ''}
        consequence="The For You feed goes back to this version's weights, diversity limits and pools for every member the next time their feed loads. The current version stays in the history."
        confirmLabel="Restore version"
        busy={isPending('restore_feed_ranking')}
        onCancel={() => setRestoring(null)}
        onConfirm={restore}
      />
    </AdminSection>
  )
}
