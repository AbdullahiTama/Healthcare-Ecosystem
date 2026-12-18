// "Domain and publishing": the web address, Publish / Unpublish, the custom domain and the history of the website.
// Presentation only; the page owns the actions. Publishing takes the saved revision (publish_website checks the rest
// again on the server), so the button is enabled only when the draft on screen is saved and complete.
import { ExternalLink, Copy } from 'lucide-react'
import { theme } from '../../../styles/theme'
import { Card, GhostBtn, Inp, TealBtn } from '../../../components/ui'
import { DOMAIN_STATUS_LABELS, HISTORY_LABELS, domainProblem, historyDetail, publicSiteUrl } from '../services/websiteService'
import { FieldGroup } from './EditorFields'
import { FORM_PANEL, PANEL } from './panelStyles'

const { gray600, gray500, border, warning } = theme

export function SiteLinks({ siteUrl, subUrl, customDomain, customDomainStatus, showToast }) {
  if (!siteUrl) return null
  return (
    <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', fontSize: 13 }}>
      <a href={siteUrl} target='_blank' rel='noopener noreferrer' style={{ display: 'inline-flex', gap: 4, alignItems: 'center' }}>{siteUrl} <ExternalLink size={12} aria-hidden /></a>
      <GhostBtn type='button' onClick={() => navigator.clipboard?.writeText(siteUrl).then(() => showToast?.('Link copied', { type: 'success' }), () => {})}><Copy size={14} aria-hidden /> Copy link</GhostBtn>
      {subUrl && <a href={subUrl} target='_blank' rel='noopener noreferrer'>{subUrl}</a>}
      {customDomain && customDomainStatus === 'verified' && <a href={`https://${customDomain}`} target='_blank' rel='noopener noreferrer'>https://{customDomain}</a>}
    </div>
  )
}

export default function PublishingPanel({
  form, website, status, slugError, problems, canPublish, publishBlock, busy, domain, setDomain, history,
  siteUrl, subUrl, onSlugChange, onPublish, onUnpublish, onSaveDomain, showToast,
}) {
  return (
    <div style={{ display: 'grid', gap: theme.layout.stackGap }}>
      <Card style={FORM_PANEL}>
        <FieldGroup title='Web address'>
          <Inp label='Address' value={form.slug} onChange={onSlugChange} error={slugError || undefined}
            helperText={`Your site: ${publicSiteUrl(form.slug || 'your-name')}`} maxLength={48} />
          {status.key === 'published' && <SiteLinks siteUrl={siteUrl} subUrl={subUrl} customDomain={website?.custom_domain} customDomainStatus={website?.custom_domain_status} showToast={showToast} />}
        </FieldGroup>
        <FieldGroup title='Publish' description='Publishing makes the saved version public. Later edits stay private until you publish again.'>
          {problems.length > 0 && <ul style={{ margin: 0, paddingLeft: 18, color: warning, fontSize: 13 }}>{problems.map((p) => <li key={p}>{p}</li>)}</ul>}
          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
            <TealBtn type='button' onClick={onPublish} disabled={!canPublish || busy === 'publish' || (status.key === 'published' && !status.changes)}>
              {busy === 'publish' ? 'Publishing…' : status.key === 'published' ? 'Publish changes' : 'Publish website'}
            </TealBtn>
            {status.key === 'published' && <GhostBtn type='button' onClick={onUnpublish} disabled={busy === 'unpublish'}>Unpublish</GhostBtn>}
            {publishBlock && <span style={{ fontSize: 12, color: gray600 }}>{publishBlock}</span>}
          </div>
        </FieldGroup>
        <FieldGroup title='Custom domain (optional)' description='Point your domain at CareFind (your account manager sends the DNS records), then request it here. It goes live only after the platform team verifies it.'>
          <div style={{ display: 'flex', gap: 10, alignItems: 'flex-end', flexWrap: 'wrap' }}>
            <div style={{ flex: 1, minWidth: 220 }}><Inp label='Domain' value={domain} onChange={setDomain} placeholder='www.yourbusiness.ng' error={domainProblem(domain) || undefined} /></div>
            <GhostBtn type='button' onClick={onSaveDomain} disabled={!website || busy === 'domain' || domain.trim().toLowerCase() === (website?.custom_domain || '')}>{domain.trim() ? 'Request domain' : 'Remove domain'}</GhostBtn>
          </div>
          {website?.custom_domain && <p style={{ margin: 0, fontSize: 13 }}>{website.custom_domain}: <strong>{DOMAIN_STATUS_LABELS[website.custom_domain_status] || website.custom_domain_status}</strong></p>}
        </FieldGroup>
      </Card>
      <Card style={PANEL}>
        <h3 style={{ margin: `0 0 ${theme.space[5]}px`, fontSize: theme.type.h3.size, fontWeight: theme.type.h3.weight }}>History</h3>
        {history.length === 0 ? <p style={{ margin: 0, fontSize: 13, color: gray500 }}>No changes recorded yet.</p> : (
          <ol style={{ listStyle: 'none', padding: 0, margin: 0, display: 'grid', gap: 8 }}>
            {history.map((h) => (
              <li key={h.id} style={{ fontSize: 13, display: 'flex', gap: 10, flexWrap: 'wrap', justifyContent: 'space-between', borderBottom: `1px solid ${border}`, paddingBottom: 6 }}>
                <span><strong>{HISTORY_LABELS[h.action] || h.action}</strong> {historyDetail(h) && <span style={{ color: gray600 }}>· {historyDetail(h)}</span>}</span>
                <span style={{ color: gray500 }}>{h.actor_email || 'System'} · {new Date(h.created_at).toLocaleString('en-NG', { dateStyle: 'medium', timeStyle: 'short' })}</span>
              </li>
            ))}
          </ol>
        )}
      </Card>
    </div>
  )
}
