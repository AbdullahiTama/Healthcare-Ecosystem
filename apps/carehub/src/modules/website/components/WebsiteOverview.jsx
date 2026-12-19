// The website at a glance, for a business that already has one: whether it is live, its addresses, what is left to do
// (the readiness checklist, from what the database holds), and the places to change it.
import { Palette, Eye, Inbox, Globe, Package } from 'lucide-react'
import { theme } from '../../../styles/theme'
import { MetricGrid, Pill, SectionCard, StatCard } from '../../../components/ui'
import { DOMAIN_STATUS_LABELS } from '../services/websiteService'
import ReadinessChecklist from './ReadinessChecklist'
import { SiteLinks } from './PublishingPanel'

const { gray600 } = theme

const DOMAIN_SHORT = { none: 'None', pending: 'Pending', verified: 'Verified', failed: 'Failed' }
const when = (iso) => (iso ? new Date(iso).toLocaleString('en-NG', { dateStyle: 'medium', timeStyle: 'short' }) : 'Never')

export default function WebsiteOverview({ website, status, readiness, websiteProductCount, newEnquiries, siteUrl, subUrl, onGoTo, onSave, busy, showToast }) {
  return (
    <div style={{ display: 'grid', gap: theme.layout.stackGap }}>
      <SectionCard headingLevel={3} title='Your website' sub={status.key === 'published' ? `Live since ${when(website?.published_at)}` : 'Not visible to the public yet.'}
        actions={<Pill label={status.label} type={status.tone} />}>
        {status.key === 'published'
          ? <SiteLinks siteUrl={siteUrl} subUrl={subUrl} customDomain={website?.custom_domain} customDomainStatus={website?.custom_domain_status} showToast={showToast} />
          : <p style={{ margin: 0, fontSize: 13, color: gray600 }}>When you publish, your site will be at {siteUrl}.</p>}
      </SectionCard>

      <MetricGrid label='Website at a glance' minColumn={160}>
        <StatCard icon={<Package />} label='Products on the website' value={websiteProductCount} sub='Active and published to the website' onClick={() => onGoTo('products')} />
        <StatCard icon={<Inbox />} label='New enquiries' value={newEnquiries ?? '…'} sub='Waiting for a reply' tone={newEnquiries > 0 ? 'warning' : undefined} onClick={() => onGoTo('enquiries')} />
        <StatCard icon={<Globe />} label='Custom domain' value={DOMAIN_SHORT[website?.custom_domain ? website.custom_domain_status : 'none'] || 'None'} sub={website?.custom_domain || DOMAIN_STATUS_LABELS.none} tone={website?.custom_domain_status === 'failed' ? 'danger' : undefined} onClick={() => onGoTo('publish')} />
        <StatCard icon={status.changes ? <Palette /> : <Eye />} label='Draft' value={status.changes ? 'Unpublished' : 'Up to date'} sub={`Last saved revision ${website?.draft_revision ?? 0}`} tone={status.changes && status.key === 'published' ? 'warning' : undefined} onClick={() => onGoTo(status.changes ? 'publish' : 'preview')} />
      </MetricGrid>

      <SectionCard headingLevel={3} title='Readiness' sub='What your website needs to go live and take orders.'>
        <ReadinessChecklist readiness={readiness} onGoTo={onGoTo} onSave={onSave} saving={busy === 'save'} />
      </SectionCard>
    </div>
  )
}
