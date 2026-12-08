// The For You ranking an admin can change: signal weights, diversity limits and candidate pools, exactly as the feed
// engine reads them (lib/feedRankingRules.js). Changes are a draft until saved; every changed field is marked with its
// saved value, the whole configuration is validated with the server's own rules before it is sent, and one save writes
// weights, diversity and pools together (save_feed_ranking). The parent remounts this editor when the saved version
// changes, which resets the draft.
import { useMemo, useState } from 'react'
import { Button, Pill } from '../../../../components/ui'
import { theme } from '../../../../styles/theme'
import { AdminSection, Notice } from '../../ui'
import { useAdmin } from '../../AdminContext.jsx'
import { useAdminMutation } from '../../hooks/useAdminQuery.js'
import {
  DIVERSITY, DIVERSITY_RANGE, POOL_KEYS, POOL_RANGE, POOLS, WEIGHT_KEYS, WEIGHT_RANGE, WEIGHTS,
  changedSettings, validateRankingConfig,
} from '../../lib/feedRankingRules.js'
import ReasonDialog from './ReasonDialog.jsx'

const toText = (cfg) => ({
  weights: Object.fromEntries(WEIGHT_KEYS.map((k) => [k, String(cfg.weights[k])])),
  diversity: Object.fromEntries(DIVERSITY.map(({ key }) => [key, String(cfg.diversity[key])])),
  pools: Object.fromEntries(POOL_KEYS.map((k) => [k, { enabled: cfg.pools[k].enabled, priority: String(cfg.pools[k].priority), limitCount: String(cfg.pools[k].limitCount) }])),
})
const num = (s) => (String(s).trim() === '' ? NaN : Number(s))
const fromText = (d) => ({
  weights: Object.fromEntries(WEIGHT_KEYS.map((k) => [k, num(d.weights[k])])),
  diversity: Object.fromEntries(DIVERSITY.map(({ key }) => [key, num(d.diversity[key])])),
  pools: Object.fromEntries(POOL_KEYS.map((k) => [k, { enabled: d.pools[k].enabled, priority: num(d.pools[k].priority), limitCount: num(d.pools[k].limitCount) }])),
})

const fieldStyle = (invalid) => ({
  width: 84, padding: '8px 10px', fontSize: 14, borderRadius: theme.radius.sm, border: `1px solid ${invalid ? theme.danger : theme.border}`,
  background: 'white', color: theme.textDark, fontVariantNumeric: 'tabular-nums', minHeight: 40, boxSizing: 'border-box',
})

function NumberField({ id, label, value, onChange, range, step = 1, error, disabled, describedBy }) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
      <label htmlFor={id} style={{ fontSize: 11.5, fontWeight: 600, color: theme.textLight }}>{label}</label>
      <input
        id={id} type="number" inputMode="decimal" min={range.min} max={range.max} step={step} value={value} disabled={disabled}
        onChange={(e) => onChange(e.target.value)} aria-invalid={Boolean(error)}
        aria-describedby={[error ? `${id}-error` : null, describedBy].filter(Boolean).join(' ') || undefined}
        style={fieldStyle(Boolean(error))}
      />
    </div>
  )
}

function Row({ title, help, helpId, changed, savedText, error, errorId, children }) {
  return (
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, alignItems: 'flex-end', justifyContent: 'space-between', padding: '12px 0', borderBottom: `1px solid ${theme.hairline}` }}>
      <div style={{ flex: '1 1 260px', minWidth: 0 }}>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          <span style={{ fontSize: 13.5, fontWeight: 600, color: theme.textDark }}>{title}</span>
          {changed && <Pill label="Unsaved" type="amber" />}
        </div>
        <div id={helpId} style={{ fontSize: 12, color: theme.textLight, marginTop: 2, lineHeight: 1.45 }}>
          {help}{changed && savedText ? ` Saved value: ${savedText}.` : ''}
        </div>
        {error && <div id={errorId} role="alert" style={{ fontSize: 12, color: theme.danger, marginTop: 4 }}>{error}</div>}
      </div>
      <div style={{ display: 'flex', gap: 12, alignItems: 'flex-end', flexWrap: 'wrap' }}>{children}</div>
    </div>
  )
}

export default function RankingEditor({ saved, ignored, currentVersion, readOnlyReason, onConflictReload }) {
  const { notify } = useAdmin()
  const { run, isPending } = useAdminMutation()
  const [draft, setDraft] = useState(() => toText(saved))
  const [confirming, setConfirming] = useState(false)
  const [conflict, setConflict] = useState(false)
  const [showErrors, setShowErrors] = useState(false)

  const config = useMemo(() => fromText(draft), [draft])
  const check = useMemo(() => validateRankingConfig(config), [config])
  const changes = useMemo(() => changedSettings(saved, config), [saved, config])
  const changedPaths = new Set(changes.map((c) => c.path))
  const errors = check.ok ? {} : check.errors
  // A field's error shows once it has been changed (or after a save attempt); a whole-group error (all weights zero,
  // every pool off) shows once anything in that group has changed.
  const touched = (path) => changedPaths.has(path) || (!path.includes('.') && changes.some((c) => c.path.startsWith(`${path}.`)))
  const fieldError = (path) => (showErrors || touched(path) ? errors[path] : null)
  const readOnly = Boolean(readOnlyReason)
  const dirty = changes.length > 0
  const total = WEIGHT_KEYS.reduce((sum, k) => sum + (Number.isFinite(config.weights[k]) ? config.weights[k] : 0), 0)

  const setWeight = (k, v) => setDraft((d) => ({ ...d, weights: { ...d.weights, [k]: v } }))
  const setDiversity = (k, v) => setDraft((d) => ({ ...d, diversity: { ...d.diversity, [k]: v } }))
  const setPool = (k, field, v) => setDraft((d) => ({ ...d, pools: { ...d.pools, [k]: { ...d.pools[k], [field]: v } } }))

  const askToSave = () => {
    setShowErrors(true)
    if (!check.ok) { notify('Some settings need fixing before you can save. They are marked in red.', 'error'); return }
    setConfirming(true)
  }

  const save = async (reason) => {
    const result = await run('save_feed_ranking', { config: check.value, expectedVersion: currentVersion, reason }, {
      success: 'Feed ranking saved. Members get it the next time their feed loads.',
      invalidate: ['get_feed_ranking'],
      onError: (err) => {
        if (err?.status === 409) { setConflict(true); setConfirming(false); return true }
        return false
      },
    })
    if (result) setConfirming(false)
  }

  const legacy = ignored && (ignored.weights.length > 0 || ignored.diversity.length > 0 || ignored.pools.length > 0)

  return (
    <>
      {conflict && (
        <Notice
          tone="warning"
          title="Someone saved the feed ranking after you opened it."
          action={<Button variant="secondary" size="sm" onClick={() => { setConflict(false); onConflictReload() }}>Load the latest version</Button>}
          style={{ marginBottom: 16 }}
        >
          Your changes were not saved. Loading the latest version discards them; you can then make them again.
        </Notice>
      )}

      {legacy && (
        <Notice tone="warning" title="Stored values the feed does not use" style={{ marginBottom: 16 }}>
          {ignored.weights.length > 0 && <>Weights saved under names the engine never reads: {ignored.weights.join(', ')}. The first save replaces them (they stay in the version history and the audit log). </>}
          {ignored.diversity.length > 0 && <>Unused diversity settings: {ignored.diversity.join(', ')}. </>}
          {ignored.pools.length > 0 && <>Pools the engine does not have: {ignored.pools.map((p) => p.label).join(', ')}. They are left as they are and have no effect.</>}
        </Notice>
      )}

      <AdminSection
        title="Ranking signals"
        subtitle="A post's score is the sum of these signals, each between 0 and 1, multiplied by its weight. Weights are relative and need not add up to 100. Keep them roughly in tens: small penalties for repeated authors and topics share the same scale."
      >
        {WEIGHTS.map((w) => {
          const path = `weights.${w.key}`
          const value = config.weights[w.key]
          const share = total > 0 && Number.isFinite(value) ? Math.round((value / total) * 100) : 0
          return (
            <Row key={w.key} title={w.label} help={w.help} helpId={`w-${w.key}-help`} changed={changedPaths.has(path)} savedText={String(saved.weights[w.key])} error={fieldError(path)} errorId={`w-${w.key}-error`}>
              <div aria-hidden="true" style={{ width: 120, display: 'flex', flexDirection: 'column', gap: 4 }}>
                <span style={{ fontSize: 11.5, color: theme.textLight }}>{share}% of the total</span>
                <span style={{ height: 6, borderRadius: 3, background: theme.hairline, overflow: 'hidden' }}>
                  <span style={{ display: 'block', height: '100%', width: `${share}%`, background: theme.tealDeep }} />
                </span>
              </div>
              <NumberField id={`w-${w.key}`} label="Weight" value={draft.weights[w.key]} onChange={(v) => setWeight(w.key, v)} range={WEIGHT_RANGE} step={0.5} error={fieldError(path)} disabled={readOnly} describedBy={`w-${w.key}-help`} />
            </Row>
          )
        })}
        {fieldError('weights') && <p role="alert" style={{ margin: '10px 0 0', fontSize: 12.5, color: theme.danger }}>{errors.weights}</p>}
      </AdminSection>

      <AdminSection title="Diversity" subtitle="Caps on one For You page, applied after ranking so no author or format dominates. Other tabs are never capped.">
        {DIVERSITY.map((d) => {
          const path = `diversity.${d.key}`
          return (
            <Row key={d.key} title={d.label} help={d.help} helpId={`d-${d.key}-help`} changed={changedPaths.has(path)} savedText={String(saved.diversity[d.key])} error={fieldError(path)} errorId={`d-${d.key}-error`}>
              <NumberField id={`d-${d.key}`} label="Posts" value={draft.diversity[d.key]} onChange={(v) => setDiversity(d.key, v)} range={DIVERSITY_RANGE[d.key]} error={fieldError(path)} disabled={readOnly} describedBy={`d-${d.key}-help`} />
            </Row>
          )
        })}
      </AdminSection>

      <AdminSection title="Candidate pools" subtitle="The For You page is filled pool by pool, lowest priority number first. Each pool adds at most its limit of posts not already added; within a pool, the highest scores go first.">
        {POOLS.map((p) => {
          const base = `pools.${p.key}`
          const changed = changedPaths.has(`${base}.enabled`) || changedPaths.has(`${base}.priority`) || changedPaths.has(`${base}.limitCount`)
          const s = saved.pools[p.key]
          const error = fieldError(base) || fieldError(`${base}.priority`) || fieldError(`${base}.limitCount`)
          return (
            <Row key={p.key} title={p.label} help={p.help} helpId={`p-${p.key}-help`} changed={changed} savedText={`${s.enabled ? 'on' : 'off'}, priority ${s.priority}, limit ${s.limitCount}`} error={error} errorId={`p-${p.key}-error`}>
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, color: theme.textDark, minHeight: 40, cursor: readOnly ? 'default' : 'pointer' }}>
                <input type="checkbox" checked={draft.pools[p.key].enabled} disabled={readOnly} onChange={(e) => setPool(p.key, 'enabled', e.target.checked)} style={{ width: 18, height: 18 }} aria-describedby={`p-${p.key}-help`} />
                On
              </label>
              <NumberField id={`p-${p.key}-priority`} label="Priority" value={draft.pools[p.key].priority} onChange={(v) => setPool(p.key, 'priority', v)} range={POOL_RANGE.priority} error={fieldError(`${base}.priority`)} disabled={readOnly} describedBy={`p-${p.key}-help`} />
              <NumberField id={`p-${p.key}-limit`} label="Limit" value={draft.pools[p.key].limitCount} onChange={(v) => setPool(p.key, 'limitCount', v)} range={POOL_RANGE.limitCount} error={fieldError(`${base}.limitCount`)} disabled={readOnly} describedBy={`p-${p.key}-help`} />
            </Row>
          )
        })}
        {fieldError('pools') && <p role="alert" style={{ margin: '10px 0 0', fontSize: 12.5, color: theme.danger }}>{errors.pools}</p>}
      </AdminSection>

      <div
        role="region"
        aria-label="Save feed ranking"
        style={{ position: 'sticky', bottom: 0, zIndex: 2, display: 'flex', flexWrap: 'wrap', gap: 12, alignItems: 'center', justifyContent: 'space-between', padding: 12, marginBottom: 24, background: theme.cardBg, border: `1px solid ${theme.border}`, borderRadius: theme.radius.lg, boxShadow: dirty ? theme.elevation?.[2] : 'none' }}
      >
        <span aria-live="polite" style={{ fontSize: 13, color: dirty ? theme.amberDeep : theme.textLight, fontWeight: dirty ? 600 : 400 }}>
          {readOnly ? readOnlyReason : dirty ? `${changes.length} unsaved change${changes.length === 1 ? '' : 's'}` : 'No unsaved changes'}
        </span>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <Button variant="ghost" onClick={() => { setDraft(toText(saved)); setShowErrors(false) }} disabled={!dirty || readOnly}>Discard changes</Button>
          <Button variant="primary" onClick={askToSave} disabled={!dirty || readOnly}>Save changes</Button>
        </div>
      </div>

      <ReasonDialog
        show={confirming}
        title="Change the For You ranking?"
        consequence="This changes the For You feed for every member the next time their feed loads. You can restore the previous version from the history below."
        changes={changes}
        confirmLabel="Save changes"
        busy={isPending('save_feed_ranking')}
        onCancel={() => setConfirming(false)}
        onConfirm={save}
      />
    </>
  )
}
