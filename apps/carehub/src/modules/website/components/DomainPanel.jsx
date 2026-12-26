// "Web address and custom domain": the website's default address (copy / open) and its custom domain, connected through
// the CareHub API (api/_handlers/website-domain.js), which attaches it to the hosting project and reports what the
// hosting provider says. The DNS records shown are the provider's own answer; nothing here invents a record or marks a
// domain connected. When the platform has no hosting credentials, the panel says so and the domain waits as pending.
import { useEffect, useRef, useState } from 'react'
import { Copy, ExternalLink, RefreshCw, Trash2 } from 'lucide-react'
import { theme } from '../../../styles/theme'
import { GhostBtn, Inp, TealBtn, RedBtn, ConfirmDialog } from '../../../components/ui'
import { DOMAIN_STATES, domainRecords, domainState, normaliseDomain } from '../services/domainState'
import { domainProblem } from '../services/websiteService'
import { FieldGroup } from './EditorFields'

const { gray600, gray500, border, danger, success, warning } = theme
const TONE = { success, warning, danger, gray: gray600, info: theme.tealDeep }

function copy(text, showToast, what = 'Link') {
  if (!navigator.clipboard?.writeText) { showToast?.('Copying is not available in this browser', { type: 'error' }); return }
  navigator.clipboard.writeText(text).then(() => showToast?.(`${what} copied`, { type: 'success' }), () => showToast?.('Could not copy', { type: 'error' }))
}

// The default address: always there, whether or not a custom domain is connected.
export function DefaultAddress({ siteUrl, subUrl, published, showToast }) {
  return (
    <div style={{ display: 'grid', gap: 8 }}>
      {[siteUrl, subUrl].filter(Boolean).map((url) => (
        <div key={url} style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', fontSize: 13 }}>
          <code style={{ wordBreak: 'break-all', background: theme.gray50, padding: '4px 8px', borderRadius: 6 }}>{url}</code>
          <GhostBtn type='button' onClick={() => copy(url, showToast)} aria-label={`Copy ${url}`}><Copy size={14} aria-hidden /> Copy URL</GhostBtn>
          {published
            ? <a href={url} target='_blank' rel='noopener noreferrer' aria-label={`Open website ${url} (opens in a new tab)`} style={{ display: 'inline-flex', gap: 4, alignItems: 'center' }}>Open website <ExternalLink size={12} aria-hidden /></a>
            : <span style={{ color: gray500 }}>Opens once the website is published</span>}
        </div>
      ))}
    </div>
  )
}

function RecordsTable({ records, showToast }) {
  if (!records.length) return null
  return (
    <div style={{ overflowX: 'auto', maxWidth: '100%' }}>
      <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13, minWidth: 480 }}>
        <caption style={{ textAlign: 'left', padding: '0 0 6px', color: gray600 }}>Add these records at the company you bought the domain from. Keep any other records you already have.</caption>
        <thead><tr>{['Purpose', 'Type', 'Name / host', 'Value', ''].map((h) => <th key={h} scope='col' style={{ textAlign: 'left', padding: 6, borderBottom: `1px solid ${border}` }}>{h}</th>)}</tr></thead>
        <tbody>
          {records.map((r) => (
            <tr key={`${r.type}-${r.name}-${r.value}`}>
              <td style={{ padding: 6 }}>{r.purpose}</td>
              <td style={{ padding: 6 }}><strong>{r.type}</strong></td>
              <td style={{ padding: 6, wordBreak: 'break-all' }}><code>{r.name}</code></td>
              <td style={{ padding: 6, wordBreak: 'break-all' }}><code>{r.value}</code></td>
              <td style={{ padding: 6 }}><GhostBtn type='button' onClick={() => copy(r.value, showToast, 'Value')} aria-label={`Copy the ${r.type} value`}><Copy size={14} aria-hidden /></GhostBtn></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

export default function DomainPanel({ businessId, website, siteUrl, subUrl, client, onChanged, showToast }) {
  const [view, setView] = useState({ status: 'loading', configured: null, error: '' })
  const [input, setInput] = useState('')
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [confirmRemove, setConfirmRemove] = useState(false)
  const alive = useRef(true)
  useEffect(() => () => { alive.current = false }, [])

  const hasWebsite = !!website?.id
  useEffect(() => {
    if (!hasWebsite || !businessId) { setView({ status: 'ready', configured: null, error: '' }); return }
    let cancelled = false
    setView((v) => ({ ...v, status: 'loading', error: '' }))
    client.status(businessId)
      .then((r) => { if (!cancelled) setView({ status: 'ready', configured: !!r.configured, error: '' }) })
      .catch((e) => { if (!cancelled) setView({ status: 'error', configured: null, error: e.message }) })
    return () => { cancelled = true }
  }, [client, businessId, hasWebsite])

  async function run(kind, fn, success) {
    setBusy(kind); setError('')
    try {
      const r = await fn()
      if (r && typeof r.configured === 'boolean') setView({ status: 'ready', configured: r.configured, error: '' })
      if (success) showToast?.(typeof success === 'function' ? success(r) : success, { type: 'success' })
      await onChanged?.()
      return r
    } catch (e) {
      console.error('[website] custom domain', kind, e?.status, e?.message)
      if (alive.current) setError(e.message)
      if (e?.body && typeof e.body.configured === 'boolean') setView({ status: 'ready', configured: e.body.configured, error: '' })
      return null
    } finally { if (alive.current) setBusy('') }
  }

  const domain = website?.custom_domain || ''
  const state = busy === 'check' ? 'verifying' : domainState(website)
  const meta = DOMAIN_STATES[state]
  const records = domainRecords(website)
  const problem = input ? domainProblem(normaliseDomain(input)) : null
  const published = website?.status === 'published'
  const checkedAt = website?.custom_domain_checked_at ? new Date(website.custom_domain_checked_at).toLocaleString('en-NG', { dateStyle: 'medium', timeStyle: 'short' }) : ''
  const providerError = website?.custom_domain_check?.error?.message

  return (
    <>
      <FieldGroup title='Default web address' description='Your website is always available here, even after you connect your own domain.'>
        <DefaultAddress siteUrl={siteUrl} subUrl={subUrl} published={published} showToast={showToast} />
      </FieldGroup>

      <FieldGroup title='Custom domain (optional)' description='Use a domain you already own, such as www.yourpharmacy.ng. You add a few DNS records at your domain provider; you do not need to move your domain or change its nameservers.'>
        {!hasWebsite && <p style={{ margin: 0, fontSize: 13, color: gray600 }}>Save your website first, then connect a domain.</p>}
        {hasWebsite && view.status === 'loading' && <p role='status' style={{ margin: 0, fontSize: 13, color: gray600 }}>Loading domain settings…</p>}
        {hasWebsite && view.status === 'error' && <p role='alert' style={{ margin: 0, fontSize: 13, color: danger }}>Could not load the domain settings: {view.error}</p>}
        {hasWebsite && view.configured === false && (
          <p role='note' style={{ margin: 0, fontSize: 13, color: warning }}>
            Automatic domain connection is not set up on this platform yet. You can still save your domain; it stays pending and does not go live until the platform team has verified it.
          </p>
        )}

        {hasWebsite && view.status !== 'loading' && !domain && (
          <form onSubmit={(e) => { e.preventDefault(); if (!problem && input.trim()) run('connect', () => client.connect(businessId, normaliseDomain(input)), 'Domain saved. Add the DNS records shown, then check again.').then((r) => { if (r) setInput('') }) }}
            style={{ display: 'flex', gap: 10, alignItems: 'flex-end', flexWrap: 'wrap' }}>
            <div style={{ flex: '1 1 220px', minWidth: 0 }}><Inp label='Domain' value={input} onChange={setInput} placeholder='www.yourbusiness.ng' error={problem || undefined} autoComplete='off' /></div>
            <TealBtn type='submit' disabled={!input.trim() || !!problem || busy === 'connect'}>{busy === 'connect' ? 'Connecting…' : 'Connect domain'}</TealBtn>
          </form>
        )}

        {domain && (
          <div style={{ display: 'grid', gap: 10 }}>
            <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', fontSize: 14 }}>
              <strong style={{ wordBreak: 'break-all' }}>{domain}</strong>
              <span role='status' style={{ color: TONE[meta.tone], fontWeight: 600 }}>{meta.label}</span>
              {state === 'active' && <a href={`https://${domain}`} target='_blank' rel='noopener noreferrer' aria-label={`Open ${domain} (opens in a new tab)`} style={{ display: 'inline-flex', gap: 4, alignItems: 'center', fontSize: 13 }}>Open <ExternalLink size={12} aria-hidden /></a>}
            </div>
            <p style={{ margin: 0, fontSize: 13, color: gray600 }}>{meta.help}</p>
            {providerError && <p style={{ margin: 0, fontSize: 13, color: danger }}>{providerError}</p>}
            <RecordsTable records={records} showToast={showToast} />
            {view.configured && !records.length && !['active', 'verified'].includes(state) && website.custom_domain_check && (
              <p style={{ margin: 0, fontSize: 13, color: gray600 }}>The hosting provider has not listed any records yet. Select Check now in a minute.</p>
            )}
            <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
              {view.configured && (
                <GhostBtn type='button' onClick={() => run('check', () => client.check(businessId), (r) => (r?.throttled ? 'Checked a moment ago. Try again shortly.' : `Checked: ${DOMAIN_STATES[r?.state]?.label || 'done'}`))} disabled={!!busy}>
                  <RefreshCw size={14} aria-hidden /> {busy === 'check' ? 'Checking…' : 'Check now'}
                </GhostBtn>
              )}
              <RedBtn type='button' onClick={() => setConfirmRemove(true)} disabled={!!busy}><Trash2 size={14} aria-hidden /> Remove domain</RedBtn>
              {checkedAt && <span style={{ fontSize: 12, color: gray500 }}>Last checked {checkedAt}</span>}
            </div>
            <p style={{ margin: 0, fontSize: 12, color: gray500 }}>
              DNS changes can take from a few minutes to 48 hours to reach everyone. A secure (https) certificate is issued by the hosting provider once the records are in place.
            </p>
          </div>
        )}
        {error && <p role='alert' style={{ margin: 0, fontSize: 13, color: danger }}>{error}</p>}
      </FieldGroup>

      <ConfirmDialog
        show={confirmRemove}
        onClose={() => setConfirmRemove(false)}
        title={`Remove ${domain}?`}
        consequence={<p style={{ margin: 0 }}>Your website will stop showing on this domain. Your default web address keeps working. You can connect a domain again later.</p>}
        confirmLabel='Remove domain'
        busy={busy === 'disconnect'}
        busyLabel='Removing…'
        onConfirm={async () => {
          const r = await run('disconnect', () => client.disconnect(businessId), (x) => `${x?.removed || 'Domain'} removed`)
          if (r) setConfirmRemove(false)
        }}
      />
    </>
  )
}
