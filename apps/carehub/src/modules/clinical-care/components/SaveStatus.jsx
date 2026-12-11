import { Check, CloudOff, Loader2, AlertTriangle, PencilLine, FileText } from 'lucide-react'
import { theme } from '../../../styles/theme'
import { SAVE_STATUS } from '../services/autosave'

const TONES = {
  neutral: { bg: theme.gray100, color: theme.gray600, Icon: FileText },
  warning: { bg: theme.warningBg, color: theme.warning, Icon: PencilLine },
  info: { bg: theme.infoBg, color: theme.info, Icon: Loader2 },
  success: { bg: theme.successBg, color: theme.success, Icon: Check },
  danger: { bg: theme.dangerBg, color: theme.danger, Icon: AlertTriangle },
}

const time = (ms) => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })

// The autosave status of the open consultation, always in view. Announced politely to screen readers, so a change to
// "Offline" or "Not saved" is heard without stealing focus. Colour is never the only signal: every status has a word.
// `announce={false}` for a second copy on the same screen, so the change is not read out twice.
export default function SaveStatus({ status, lastSavedAt, announce = true }) {
  const s = SAVE_STATUS[status] || SAVE_STATUS.draft
  const tone = TONES[s.tone] || TONES.neutral
  const Icon = status === 'offline' ? CloudOff : tone.Icon
  const when = status === 'saved' && lastSavedAt ? ' at ' + time(lastSavedAt) : ''
  return (
    <div role={announce ? 'status' : undefined} aria-live={announce ? 'polite' : undefined} title={s.detail} data-status={status}
      style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '5px 11px', borderRadius: theme.radius.full, background: tone.bg, color: tone.color, fontSize: 12, fontWeight: 700, whiteSpace: 'nowrap' }}>
      <Icon size={13} aria-hidden='true' />
      <span>{s.label}{when}</span>
    </div>
  )
}
