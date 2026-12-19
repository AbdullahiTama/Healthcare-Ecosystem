// Confirms applying a website template, and says plainly what changes and what stays. Applying saves the draft through
// the same save_website_draft call as the Save button (the server checks the permission, the business and the
// revision); the public site does not change until the owner publishes.
import { useEffect, useMemo, useState } from 'react'
import { APPLY_KEEPS, applyDesign, sampleFill } from '@care-ecosystem/shared-website'
import { theme } from '../../../styles/theme'
import { Button, Modal, Toggle } from '../../../components/ui'

const { gray600, textDark, danger, dangerBg, border } = theme

const listStyle = { margin: `${theme.space[3]}px 0 0`, paddingLeft: theme.space[10], fontSize: theme.type.body.size, lineHeight: 1.6, color: textDark }
const headingStyle = { margin: 0, fontSize: theme.type.bodySm.size, fontWeight: 700, color: gray600, textTransform: 'uppercase', letterSpacing: '0.04em' }

export default function ApplyTemplateDialog({ design, template, content, sections, dirty, initialSamples = false, busy, error, onCancel, onConfirm }) {
  const [useColors, setUseColors] = useState(true)
  const [addSamples, setAddSamples] = useState(initialSamples)
  useEffect(() => { setUseColors(true); setAddSamples(initialSamples) }, [design?.id, initialSamples])

  const fill = useMemo(() => (design ? sampleFill(content, design, sections) : {}), [content, design, sections])
  const result = useMemo(
    () => (design ? applyDesign({ template, content, design, useColors, addSamples, sections }) : null),
    [design, template, content, useColors, addSamples, sections],
  )
  if (!design) return null

  return (
    <Modal show onClose={busy ? undefined : onCancel} preventClose={busy} title={`Apply “${design.name}”?`} footer={(
      <>
        <Button variant='ghost' size='md' onClick={onCancel} disabled={busy} style={{ flex: 1 }}>Cancel</Button>
        <Button variant='primary' size='md' onClick={() => onConfirm({ useColors, addSamples })} loading={busy} loadingText='Applying…' style={{ flex: 1 }}>
          Apply template
        </Button>
      </>
    )}>
      <div style={{ display: 'grid', gap: theme.space[8] }}>
        <p style={{ margin: 0, fontSize: theme.type.body.size, color: gray600, lineHeight: 1.6 }}>
          Your draft is saved with this template. Nothing changes on your public website until you publish, and you can restore your previous design from the Templates tab.
        </p>

        <section aria-labelledby='apply-changes'>
          <h3 id='apply-changes' style={headingStyle}>What changes</h3>
          <ul style={listStyle}>
            {result.changes.map((c) => <li key={c}>{c}</li>)}
            {dirty && <li>Your unsaved edits are saved too</li>}
          </ul>
        </section>

        <div style={{ borderTop: `1px solid ${border}` }}>
          <Toggle label='Use the template’s colours' desc={useColors ? 'Your logo and images stay; the main and accent colours change.' : 'Your current colours are kept.'} value={useColors} onChange={setUseColors} />
          {Object.keys(fill).length > 0 && (
            <Toggle label='Add sample text to empty sections' desc='Short starter text you then replace. Publishing waits until it is replaced.' value={addSamples} onChange={setAddSamples} />
          )}
        </div>

        <section aria-labelledby='apply-keeps'>
          <h3 id='apply-keeps' style={headingStyle}>What stays the same</h3>
          <ul style={listStyle}>{APPLY_KEEPS.map((k) => <li key={k}>{k}</li>)}</ul>
        </section>

        {error && <div role='alert' style={{ padding: theme.space[6], borderRadius: theme.radius.md, background: dangerBg, color: danger, fontSize: theme.type.body.size }}>{error}</div>}
      </div>
    </Modal>
  )
}
