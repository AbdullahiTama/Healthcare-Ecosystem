// "Report this article": a reader tells the moderators what is wrong with a published article. The health reasons
// come first and say what they mean (lib/healthContent.js REPORT_OPTIONS). Signed-out readers are sent to sign in and
// brought back. A second report about the same article while the first is open is answered "already reported".
import { useState } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { Flag } from 'lucide-react'
import { theme } from '../../styles/theme'
import { Modal } from '../../components/ui'
import { REPORT_OPTIONS } from '../../lib/healthContent.js'
import { newsRepository } from './repositories'
import { useT, useText } from '../../i18n/LanguageContext.jsx'

// Catalogue keys (ui.report.*). The reasons themselves describe health harms and stay English until reviewed.
const MESSAGES = {
  sent: ['ui.report.sent', 'success'],
  already: ['ui.report.already', 'success'],
  unavailable: ['ui.report.unavailable', 'error'],
}

export default function ReportArticle({ article, user, isMobile, onDone }) {
  const location = useLocation()
  const t = useT()
  const text = useText()
  const [open, setOpen] = useState(false)
  const [sending, setSending] = useState(false)

  const linkStyle = { display: 'inline-flex', alignItems: 'center', gap: 6, minHeight: 44, padding: '0 4px', background: 'none', border: 'none', color: theme.textMid, fontSize: 13, fontWeight: 700, fontFamily: theme.fontFamily, cursor: 'pointer', textDecoration: 'underline', textUnderlineOffset: 3 }

  if (!user) {
    return (
      <Link to="/login" state={{ from: location.pathname }} style={linkStyle}>
        <Flag size={14} aria-hidden="true" /> {t('ui.report.signIn')}
      </Link>
    )
  }

  async function send(reason) {
    setSending(true)
    try {
      const result = await newsRepository.reportArticle(article.id, user.id, reason)
      const [key, type] = MESSAGES[result] || MESSAGES.sent
      onDone?.(text(key), type)
      setOpen(false)
    } catch (e) {
      console.error('[news] report failed:', e?.message)
      onDone?.(text('ui.report.failed'), 'error')
    } finally {
      setSending(false)
    }
  }

  return (
    <>
      <button type="button" onClick={() => setOpen(true)} aria-haspopup="dialog" style={linkStyle}>
        <Flag size={14} aria-hidden="true" /> {t('ui.report.article')}
      </button>
      <Modal show={open} onClose={() => !sending && setOpen(false)} title={text('ui.report.article')} sheet={isMobile}>
        <p style={{ margin: '0 0 14px 0', fontSize: 13, color: theme.gray600, lineHeight: 1.6 }}>
          {t('ui.report.intro')}{' '}
          <span lang="en">If someone is in danger now, call 112.</span>
        </p>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {REPORT_OPTIONS.map((o) => (
            <button
              key={o.category}
              lang="en"
              type="button"
              onClick={() => send(o.reason)}
              disabled={sending}
              style={{
                display: 'block', width: '100%', minHeight: 44, padding: '10px 14px', borderRadius: theme.radius.md,
                border: `1px solid ${theme.gray200}`, background: '#fff', textAlign: 'left', fontFamily: theme.fontFamily,
                cursor: sending ? 'wait' : 'pointer',
              }}
            >
              <span style={{ display: 'block', fontSize: 13, fontWeight: 700, color: theme.navy }}>{o.reason}</span>
              {o.hint && <span style={{ display: 'block', fontSize: 12, color: theme.textMid, marginTop: 2 }}>{o.hint}</span>}
            </button>
          ))}
        </div>
      </Modal>
    </>
  )
}
