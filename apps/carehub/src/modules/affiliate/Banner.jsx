// A one-line notice in the affiliate portal: information, a warning, a problem or a success.
import { AlertTriangle, CheckCircle2, Info } from 'lucide-react'
import { theme } from '../../styles/theme'

export default function Banner({ tone = 'info', children }) {
  const colours = {
    info: [theme.infoBg, theme.info], warn: [theme.warningBg, theme.warning], danger: [theme.dangerBg, theme.danger], success: [theme.successBg, theme.success],
  }[tone]
  const Icon = tone === 'success' ? CheckCircle2 : tone === 'info' ? Info : AlertTriangle
  return (
    <div role={tone === 'danger' ? 'alert' : 'status'} style={{ display: 'flex', gap: 8, alignItems: 'flex-start', padding: '12px 14px', borderRadius: 10, background: colours[0], color: colours[1], fontSize: 13, lineHeight: 1.5, marginBottom: 16 }}>
      <Icon size={16} style={{ flexShrink: 0, marginTop: 1 }} aria-hidden='true' /> <div>{children}</div>
    </div>
  )
}
