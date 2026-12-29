import { useCallback, useEffect, useState } from 'react'
import { adrReportRepository } from './repositories'
import { EVIDENCE_LINK_SECONDS } from './evidence'
import { theme } from '../../styles/theme'

const RENEW_MS = (EVIDENCE_LINK_SECONDS - 300) * 1000
const note = { fontSize: 12, color: theme.textLight }

// One private evidence file, as a picture that opens in full (photo) or as a link. The link is made for the signed-in
// user, expires, and is renewed while the page stays open.
export default function EvidenceFile({ value, label = 'Evidence photo', photo = false, height = 110, children, repository = adrReportRepository }) {
  const [state, setState] = useState({ url: null, failed: false })
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    let live = true
    const sign = () => repository.signEvidence(value).then(
      (url) => { if (live) setState({ url, failed: false }) },
      () => { if (live) setState({ url: null, failed: true }) })
    setState({ url: null, failed: false })
    sign()
    const timer = setInterval(sign, RENEW_MS)
    return () => { live = false; clearInterval(timer) }
  }, [value, repository, attempt])
  const retry = useCallback(() => setAttempt((n) => n + 1), [])

  const waiting = state.failed ? (
    <span role="alert" style={note}>
      This file could not be opened.{' '}
      <button type="button" onClick={retry} style={{ background: 'none', border: 'none', padding: 0, font: 'inherit', fontWeight: 700, color: theme.tealDeep, textDecoration: 'underline', cursor: 'pointer' }}>Try again</button>
    </span>
  ) : <span role="status" style={note}>Loading…</span>

  if (!photo) {
    return state.url
      ? <a href={state.url} target="_blank" rel="noopener noreferrer" style={{ fontSize: 12.5, color: theme.tealDeep, fontWeight: 600 }}>{children || label}</a>
      : waiting
  }
  if (!state.url) return <div style={{ height, background: theme.gray100, display: 'flex', alignItems: 'center', justifyContent: 'center', textAlign: 'center', padding: 8, boxSizing: 'border-box' }}>{waiting}</div>
  return (
    <a href={state.url} target="_blank" rel="noopener noreferrer" style={{ display: 'block', textDecoration: 'none', color: 'inherit' }}>
      <img src={state.url} alt={label} onError={() => setState({ url: null, failed: true })} style={{ width: '100%', height, objectFit: 'cover', display: 'block', background: theme.gray100 }} />
      {children}
    </a>
  )
}
