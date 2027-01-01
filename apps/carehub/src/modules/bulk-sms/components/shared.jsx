// Small pieces the Bulk SMS panels share.
import { theme } from '../../../styles/theme'
import { Button, GhostBtn, Pill } from '../../../components/ui'
import { ResourceView } from '../../hr/components/common'
import { campaignStatus, canSendNow, reasonText } from '../services/labels'

const TONES = { info: [theme.infoBg, theme.navy], warning: [theme.warningBg, theme.amberText], success: [theme.successBg, theme.navy], danger: [theme.dangerBg, theme.danger] }

export function Notice({ tone = 'info', children, action, onAction }) {
  const [background, color] = TONES[tone]
  return (
    <div role={tone === 'danger' ? 'alert' : 'status'} style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center', justifyContent: 'space-between', background, color, borderRadius: theme.radius.md, padding: '10px 14px', fontSize: 13, lineHeight: 1.5, marginBottom: theme.layout.stackGap }}>
      <span style={{ minWidth: 0, flex: '1 1 240px' }}>{children}</span>
      {action && <GhostBtn onClick={onAction}>{action}</GhostBtn>}
    </div>
  )
}

export const View = (props) => <ResourceView unavailableText='The database update for Bulk SMS has not been applied to this environment yet.' {...props} />

// Why this business cannot send now, and whether sending is only a test. Shown wherever a campaign can be started.
export function SendingNotice({ options }) {
  if (!options || !canSendNow(options)) return null // AccessNotice has said it already
  return (
    <>
      {options.problem && <Notice tone='warning'>{reasonText(options.problem)}</Notice>}
      {options.test_mode && !options.problem && <Notice tone='warning'>Test mode: messages run from start to finish but none reaches a phone.</Notice>}
    </>
  )
}

// Stopped for now: what was sent before, the credit and the opt-outs stay open to read.
export const AccessNotice = ({ options }) => (canSendNow(options) ? null : <Notice tone='danger'>{reasonText(options.problem)}</Notice>)

export function CampaignStatus({ c }) { const [label, type] = campaignStatus(c); return <Pill label={label} type={type} /> }

export function Pages({ offset, limit, total, onChange, label }) {
  if (total <= limit) return null
  return (
    <nav aria-label={label} style={{ display: 'flex', gap: 10, alignItems: 'center', justifyContent: 'flex-end', marginTop: 12, fontSize: 12.5, color: theme.gray600 }}>
      <span>{offset + 1} to {Math.min(offset + limit, total)} of {total.toLocaleString()}</span>
      <Button variant='ghost' size='sm' disabled={offset === 0} onClick={() => onChange(Math.max(0, offset - limit))}>Previous</Button>
      <Button variant='ghost' size='sm' disabled={offset + limit >= total} onClick={() => onChange(offset + limit)}>Next</Button>
    </nav>
  )
}

// Which words a permission recorded now will be filed with. Silent until the database keeps them (carehub_20270440).
export function WordingNotice({ settings }) {
  if (!settings?.wording_history) return null
  return settings.consent_wording
    ? <Notice>Recorded with your current permission wording, version {settings.consent_version}: “{settings.consent_wording}” If people were asked in other words, keep the original form as well.</Notice>
    : <Notice tone='warning'>Your business has no permission wording saved, so this record cannot show what people were asked. Add it in Settings first if you can.</Notice>
}

export const Row = ({ children, style }) => <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'flex-end', ...style }}>{children}</div>
export const MessageText = ({ children }) => <div style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', background: theme.gray50, border: `1px solid ${theme.border}`, borderRadius: theme.radius.md, padding: 12, fontSize: 13.5, lineHeight: 1.5, color: theme.navy }}>{children}</div>
