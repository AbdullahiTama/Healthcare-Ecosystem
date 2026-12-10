// Staged experiments on the For You feed (content_distribution_experiments). The console changes the kill switch and the
// rollout only (update_distribution_experiment); an experiment's overrides are shown, with any the engine ignores called
// out, and its results are loaded on demand (get_distribution_experiment_stats) with failures shown, never hidden.
import { useState } from 'react'
import { Button, Empty, Loading, Pill } from '../../../../components/ui'
import { theme } from '../../../../styles/theme'
import { AdminSection, Notice, QueryError } from '../../ui'
import { useAdmin } from '../../AdminContext.jsx'
import { useAdminMutation, useAdminQuery } from '../../hooks/useAdminQuery.js'
import { experimentOverrides, experimentStatus, validateExperimentUpdate } from '../../lib/feedRankingRules.js'

const STATUS_PILL = { live: 'green', scheduled: 'blue', ended: 'gray', off: 'gray' }
const describe = (v) => (typeof v === 'object' ? JSON.stringify(v) : String(v))

function ExperimentStats({ experimentKey, variant }) {
  const { data, isLoading, error, refetch } = useAdminQuery('get_distribution_experiment_stats', { key: experimentKey }, { staleTime: 60_000 })
  if (isLoading) return <Loading text="Loading results…" />
  if (error) return <QueryError error={error} onRetry={refetch} prefix="Results could not be loaded." />
  const rows = data?.data || []
  if (!rows.length) return <p style={{ margin: '8px 0 0', fontSize: 13, color: theme.textLight }}>No events recorded yet.</p>
  const groups = ['control', variant].map((g) => {
    const of = (type) => rows.find((r) => r.variant === g && r.event_type === type)
    const views = of('feed_view')
    const engage = of('engage')
    const report = of('report')
    const viewers = Number(views?.distinct_users || 0)
    return {
      group: g,
      views: Number(views?.event_count || 0),
      viewers,
      engage: Number(engage?.event_count || 0),
      reports: Number(report?.event_count || 0),
      perViewer: viewers > 0 ? (Number(engage?.event_count || 0) / viewers).toFixed(2) : '—',
    }
  })
  const th = { textAlign: 'left', padding: '6px 8px', fontSize: 11.5, color: theme.textLight, fontWeight: 600, borderBottom: `1px solid ${theme.hairline}` }
  const td = { padding: '6px 8px', fontSize: 13, color: theme.textDark, fontVariantNumeric: 'tabular-nums', borderBottom: `1px solid ${theme.hairline}` }
  return (
    <div style={{ marginTop: 8, overflowX: 'auto' }}>
      <table style={{ borderCollapse: 'collapse', minWidth: 420, width: '100%' }}>
        <caption style={{ textAlign: 'left', fontSize: 12, color: theme.textLight, paddingBottom: 6 }}>
          Signed-in readers are counted once; signed-out readers are counted in events only. The groups differ in size, so compare engagements per reader, not totals.
        </caption>
        <thead><tr><th scope="col" style={th}>Group</th><th scope="col" style={th}>Feed views</th><th scope="col" style={th}>Signed-in readers</th><th scope="col" style={th}>Engagements</th><th scope="col" style={th}>Engagements per reader</th><th scope="col" style={th}>Reports</th></tr></thead>
        <tbody>
          {groups.map((g) => (
            <tr key={g.group}>
              <th scope="row" style={{ ...td, fontWeight: 600 }}>{g.group === 'control' ? 'Control' : `Treatment (${g.group})`}</th>
              <td style={td}>{g.views}</td><td style={td}>{g.viewers}</td><td style={td}>{g.engage}</td><td style={td}>{g.perViewer}</td><td style={td}>{g.reports}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function ExperimentCard({ experiment, readOnlyReason }) {
  const { confirm, notify } = useAdmin()
  const { run, isPending } = useAdminMutation()
  const [enabled, setEnabled] = useState(Boolean(experiment.enabled))
  const [rollout, setRollout] = useState(String(Number(experiment.rollout_pct) || 0))
  const [showStats, setShowStats] = useState(false)
  const status = experimentStatus(experiment)
  const overrides = experimentOverrides(experiment.config)
  const pct = rollout.trim() === '' ? NaN : Number(rollout)
  const check = validateExperimentUpdate({ enabled, rolloutPct: pct })
  const changed = enabled !== Boolean(experiment.enabled) || pct !== Number(experiment.rollout_pct)
  const readOnly = Boolean(readOnlyReason)
  const id = `exp-${experiment.key}`

  const save = async () => {
    if (!check.ok) { notify(check.error, 'error'); return }
    const widening = check.value.enabled && (!experiment.enabled || check.value.rolloutPct > Number(experiment.rollout_pct))
    if (widening) {
      const ok = await confirm({
        title: experiment.enabled ? 'Show this experiment to more readers?' : 'Start this experiment?',
        consequence: `${check.value.rolloutPct}% of readers will get the treatment ranking on For You${overrides.used.length ? '' : ', which currently changes nothing the engine reads'}. Everyone else stays on the saved ranking.`,
        confirmLabel: experiment.enabled ? 'Increase rollout' : 'Start experiment',
        danger: false,
      })
      if (!ok) return
    }
    await run('update_distribution_experiment', { key: experiment.key, enabled: check.value.enabled, rolloutPct: check.value.rolloutPct, expectedUpdatedAt: experiment.updated_at }, {
      success: check.value.enabled ? `Experiment saved: ${check.value.rolloutPct}% of readers.` : 'Experiment turned off.',
      invalidate: ['get_feed_ranking'],
    })
  }

  return (
    <article aria-labelledby={`${id}-title`} style={{ padding: '14px 0', borderBottom: `1px solid ${theme.hairline}` }}>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        <h3 id={`${id}-title`} style={{ margin: 0, fontSize: 14, fontWeight: 700, color: theme.textDark }}>{experiment.label || experiment.key}</h3>
        <Pill label={status.label} type={STATUS_PILL[status.key]} />
        <code style={{ fontSize: 11.5, color: theme.textLight }}>{experiment.key}</code>
      </div>
      {experiment.description && <p style={{ margin: '4px 0 0', fontSize: 12.5, color: theme.textMid }}>{experiment.description}</p>}

      <div style={{ marginTop: 10, fontSize: 12.5, color: theme.textMid, lineHeight: 1.55 }}>
        <div><strong>Control:</strong> every other reader gets the saved ranking above.</div>
        <div>
          <strong>Treatment ({experiment.variant || 'treatment'}):</strong>{' '}
          {overrides.used.length ? <>the saved ranking with {overrides.used.map((o) => `${o.path} = ${describe(o.value)}`).join(', ')}.</> : 'the saved ranking with no override the engine reads, so it ranks exactly like control.'}
        </div>
      </div>
      {overrides.ignored.length > 0 && (
        <Notice tone="warning" title="Some overrides have no effect" style={{ marginTop: 10 }}>
          The feed engine does not read {overrides.ignored.map((o) => o.path).join(', ')}. Changing an experiment's overrides is not available here.
        </Notice>
      )}

      <div style={{ display: 'flex', gap: 16, alignItems: 'flex-end', flexWrap: 'wrap', marginTop: 12 }}>
        <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, color: theme.textDark, minHeight: 40 }}>
          <input type="checkbox" checked={enabled} disabled={readOnly} onChange={(e) => setEnabled(e.target.checked)} style={{ width: 18, height: 18 }} />
          Running
        </label>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <label htmlFor={`${id}-rollout`} style={{ fontSize: 11.5, fontWeight: 600, color: theme.textLight }}>Readers in treatment (%)</label>
          <input id={`${id}-rollout`} type="number" min={0} max={100} step={1} value={rollout} disabled={readOnly} onChange={(e) => setRollout(e.target.value)}
            aria-invalid={!check.ok}
            style={{ width: 96, padding: '8px 10px', fontSize: 14, borderRadius: theme.radius.sm, border: `1px solid ${check.ok ? theme.border : theme.danger}`, minHeight: 40, boxSizing: 'border-box' }} />
        </div>
        <Button variant="primary" size="sm" onClick={save} disabled={!changed || readOnly || isPending('update_distribution_experiment')}>
          {isPending('update_distribution_experiment') ? 'Saving…' : 'Save experiment'}
        </Button>
        <Button variant="ghost" size="sm" onClick={() => setShowStats((s) => !s)} aria-expanded={showStats} aria-controls={`${id}-stats`}>
          {showStats ? 'Hide results' : 'Show results'}
        </Button>
      </div>
      {!check.ok && changed && <p role="alert" style={{ margin: '6px 0 0', fontSize: 12, color: theme.danger }}>{check.error}</p>}
      <div id={`${id}-stats`}>{showStats && <ExperimentStats experimentKey={experiment.key} variant={experiment.variant || 'treatment'} />}</div>
    </article>
  )
}

export default function ExperimentsPanel({ experiments, unavailable, readOnlyReason }) {
  const live = (experiments || []).filter((e) => experimentStatus(e).key === 'live')
  return (
    <AdminSection title="Experiments" subtitle="Each reader is placed in control or treatment by a stable hash of their id, so they stay in the same group. Only the switch and the rollout can be changed here.">
      {unavailable && <Notice tone="danger" title="Experiments could not be loaded.">Use Refresh to try again.</Notice>}
      {!unavailable && live.length > 1 && (
        <Notice tone="warning" title="More than one experiment is live" style={{ marginBottom: 8 }}>
          The feed applies only the first live experiment it reads, and that order is not fixed, so results are unreliable. Leave one running.
        </Notice>
      )}
      {!unavailable && experiments && experiments.length === 0 && <Empty title="No experiments" description="Experiments are set up in the database; none exist yet." />}
      {!unavailable && (experiments || []).map((e) => <ExperimentCard key={`${e.key}:${e.updated_at}`} experiment={e} readOnlyReason={readOnlyReason} />)}
    </AdminSection>
  )
}
