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

const MESSAGES = {
  sent: ['Thanks. A moderator will review this article.', 'success'],
  already: ['You have already reported this article. A moderator will review it.', 'success'],
  unavailable: ['Reporting articles is not available yet. Please try again later.', 'error'],
}

export default function ReportArticle({ article, user, isMobile, onDone }) {
  const location = useLocation()
  const [open, setOpen] = useState(false)
  const [sending, setSending] = useState(false)

  const linkStyle = { display: 'inline-flex', alignItems: 'center', gap: 6, minHeight: 44, padding: '0 4px', background: 'none', border: 'none', color: theme.textMid, fontSize: 13, fontWeight: 700, fontFamily: theme.fontFamily, cursor: 'pointer', textDecoration: 'underline', textUnderlineOffset: 3 }

  if (!user) {
    return (
      <Link to="/login" state={{ from: location.pathname }} style={linkStyle}>
        <Flag size={14} aria-hidden="true" /> Sign in to report this article
      </Link>
    )
  }

  async function send(reason) {
    setSending(true)
    try {
      const result = await newsRepository.reportArticle(article.id, user.id, reason)
      const [msg, type] = MESSAGES[result] || MESSAGES.sent
      onDone?.(msg, type)
      setOpen(false)
    } catch (e) {
      console.error('[news] report failed:', e?.message)
      onDone?.('The report could not be sent. Please try again.', 'error')
    } finally {
      setSending(false)
    }
  }

  return (
    <>
      <button type="button" onClick={() => setOpen(true)} aria-haspopup="dialog" style={linkStyle}>
        <Flag size={14} aria-hidden="true" /> Report this article
      </button>
      <Modal show={open} onClose={() => !sending && setOpen(false)} title="Report this article" sheet={isMobile}>
        <p style={{ margin: '0 0 14px 0', fontSize: 13, color: theme.gray600, lineHeight: 1.6 }}>
          What is wrong with it? A moderator reviews every report. The writer is not told who reported it.
          If someone is in danger now, call 112.
        </p>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {REPORT_OPTIONS.map((o) => (
            <button
              key={o.category}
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
