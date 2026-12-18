// Commerce > Storefront: where customers meet the store. Two channels share one catalogue, one stock count, one checkout
// and one order inbox: the CareFind Shop (the business's store page on CareFind) and the business website (built in the
// website builder). This section only reads and links; publishing a product stays in Products, building the site stays
// in the website builder, and the database decides what is actually public (website_public_site, the Shop's published
// listings), so a link shown here never makes anything visible by itself.
import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { Store, Globe, ExternalLink, CheckCircle2, AlertTriangle, ShoppingCart } from 'lucide-react'
import { theme } from '../../../styles/theme'
import { SectionCard, MetricGrid, StatCard, Pill, Skeleton, ErrorState, GhostBtn } from '../../../components/ui'
import { isLive, channelsOf } from '../services/publication'
import { stockState } from '../services/commerceStatus'
import { DOMAIN_STATUS_LABELS, publicSiteUrl, subdomainUrl, websiteStatus } from '../../website/services/websiteService'

const { gray600, navy, tealDeep, warning, success } = theme

const CAREFIND_ORIGIN = (import.meta.env.VITE_CAREFIND_URL || 'https://carefind.app').replace(/\/+$/, '')
// The CareFind store page (apps/carefind, /store/:businessId). CareFind shows it only for an active business that is
// listed on CareFind; it lists only Active, published, unrestricted listings.
export const carefindStoreUrl = (businessId) => (businessId ? `${CAREFIND_ORIGIN}/store/${encodeURIComponent(businessId)}` : '')

// Why the CareFind store page is not showing, in the order a merchant can fix it.
export function carefindStoreProblems({ brand, approved }) {
  const problems = []
  if (!approved) problems.push({ key: 'approval', text: 'Your seller application is not approved yet.', section: 'settings' })
  if (brand?.status && brand.status !== 'active') problems.push({ key: 'status', text: 'Your business is not active on CareFind.' })
  if (brand?.visible_on_carefind === false) problems.push({ key: 'hidden', text: 'Your business is hidden from CareFind (Settings > Business profile > Listed on CareFind).', href: '/dashboard/settings' })
  return problems
}

function Fact({ label, children }) {
  return (
    <div style={{ display: 'grid', gap: 2 }}>
      <dt style={{ fontSize: 12, color: gray600 }}>{label}</dt>
      <dd style={{ margin: 0, fontSize: 14, color: navy, overflowWrap: 'anywhere' }}>{children}</dd>
    </div>
  )
}

function OutLink({ href, children }) {
  return (
    <a href={href} target='_blank' rel='noopener noreferrer' style={{ display: 'inline-flex', alignItems: 'center', gap: 4, color: tealDeep, fontWeight: 700 }}>
      {children} <ExternalLink size={13} aria-hidden /><span style={{ position: 'absolute', width: 1, height: 1, overflow: 'hidden', clip: 'rect(0,0,0,0)' }}> (opens in a new tab)</span>
    </a>
  )
}

export default function StorefrontSection({ brand, approved, listings = [], canManageWebsite, websiteRepo, onGoTo }) {
  const [site, setSite] = useState({ status: 'loading', website: null, error: '' })

  async function loadSite() {
    setSite({ status: 'loading', website: null, error: '' })
    try {
      const website = await websiteRepo.getWebsite(brand.id)
      setSite({ status: website?.unavailable ? 'unavailable' : 'ready', website: website?.unavailable ? null : website, error: '' })
    } catch (e) {
      console.error('[commerce] storefront website load failed:', e)
      setSite({ status: 'error', website: null, error: 'Could not load your website.' })
    }
  }
  useEffect(() => { loadSite() }, [brand.id])

  const live = listings.filter((r) => isLive(r.ecommerce))
  const onCareFind = live.filter((r) => channelsOf(r.ecommerce).carefind)
  const onWebsite = live.filter((r) => channelsOf(r.ecommerce).website)
  const buyable = (rows) => rows.filter((r) => stockState(r.product).key !== 'out').length

  const problems = carefindStoreProblems({ brand, approved })
  const storeUrl = carefindStoreUrl(brand.id)

  const website = site.website
  const status = websiteStatus(website)
  const isPublished = website?.status === 'published'
  const siteUrl = isPublished ? publicSiteUrl(website.slug) : ''
  const subUrl = isPublished ? subdomainUrl(website.slug) : ''
  const domainStatus = website?.custom_domain ? (website.custom_domain_status || 'pending') : 'none'

  return (
    <div style={{ display: 'grid', gap: 16 }}>
      <SectionCard title='CareFind Shop' sub='Your store page on CareFind. Customers find it from your products, your business profile and search.'
        actions={<GhostBtn type='button' onClick={() => onGoTo('products', { channel: 'carefind' })}>Products on CareFind</GhostBtn>}>
        <div style={{ display: 'grid', gap: 14 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            {problems.length === 0
              ? <Pill type='green' label={<span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}><CheckCircle2 size={11} aria-hidden /> Store page is live</span>} />
              : <Pill type='amber' label={<span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}><AlertTriangle size={11} aria-hidden /> Store page not showing</span>} />}
            {problems.length === 0 && <OutLink href={storeUrl}>View your CareFind store</OutLink>}
          </div>
          {problems.length > 0 && (
            <ul style={{ margin: 0, paddingLeft: 18, display: 'grid', gap: 6, fontSize: 13, color: gray600 }}>
              {problems.map((p) => (
                <li key={p.key}>
                  {p.text}{' '}
                  {p.section && <button type='button' onClick={() => onGoTo(p.section, {})} style={{ border: 0, background: 'none', padding: 0, color: tealDeep, fontWeight: 700, cursor: 'pointer', textDecoration: 'underline' }}>Open Settings</button>}
                  {p.href && <Link to={p.href} style={{ color: tealDeep, fontWeight: 700 }}>Open business settings</Link>}
                </li>
              ))}
            </ul>
          )}
          <MetricGrid label='CareFind Shop figures' minColumn={160}>
            <StatCard compact icon={<Store />} label='Products on CareFind' value={String(onCareFind.length)} sub='Active and published' onClick={() => onGoTo('products', { channel: 'carefind' })} />
            <StatCard compact icon={<ShoppingCart />} label='Can be bought now' value={String(buyable(onCareFind))} sub='Published and in stock' />
          </MetricGrid>
        </div>
      </SectionCard>

      <SectionCard title='Your business website' sub='Your own site, with your products, opening hours and contact details.'
        actions={canManageWebsite ? <Link to='/dashboard/website' style={{ color: tealDeep, fontWeight: 700, fontSize: 13 }}>Open the website builder</Link> : null}>
        {site.status === 'loading' ? (
          <div aria-busy='true' style={{ display: 'grid', gap: 8 }}><Skeleton height={18} width='40%' /><Skeleton height={14} width='70%' /></div>
        ) : site.status === 'error' ? (
          <ErrorState message={site.error} onRetry={loadSite} />
        ) : site.status === 'unavailable' ? (
          <p role='status' style={{ margin: 0, fontSize: 13, color: gray600 }}>Business websites are not switched on for this workspace yet.</p>
        ) : !website ? (
          <div style={{ display: 'grid', gap: 8, fontSize: 13, color: gray600 }}>
            <p style={{ margin: 0 }}>You have not created a website yet. The guided setup takes five steps: template, details, products, preview and publish.</p>
            {canManageWebsite
              ? <Link to='/dashboard/website' style={{ color: tealDeep, fontWeight: 700 }}>Start the website setup</Link>
              : <p style={{ margin: 0 }}>Ask the business owner, or a role with "Manage website", to create it.</p>}
          </div>
        ) : (
          <div style={{ display: 'grid', gap: 14 }}>
            <dl style={{ margin: 0, display: 'grid', gap: 12, gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))' }}>
              <Fact label='Status'><Pill type={status.tone} label={status.label} /></Fact>
              <Fact label='Web address'>{siteUrl ? <OutLink href={siteUrl}>{siteUrl.replace(/^https?:\/\//, '')}</OutLink> : 'Shows once the website is published'}</Fact>
              {subUrl && <Fact label='Short address'><OutLink href={subUrl}>{subUrl.replace(/^https?:\/\//, '')}</OutLink></Fact>}
              <Fact label='Custom domain'>
                {website.custom_domain ? (
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                    {domainStatus === 'verified' && isPublished ? <OutLink href={`https://${website.custom_domain}`}>{website.custom_domain}</OutLink> : website.custom_domain}
                    <Pill type={domainStatus === 'verified' ? 'green' : domainStatus === 'failed' ? 'red' : 'amber'} label={DOMAIN_STATUS_LABELS[domainStatus] || domainStatus} />
                  </span>
                ) : DOMAIN_STATUS_LABELS.none}
              </Fact>
            </dl>
            <MetricGrid label='Website figures' minColumn={160}>
              <StatCard compact icon={<Globe />} label='Products on your website' value={String(onWebsite.length)} sub='Active and published' onClick={() => onGoTo('products', { channel: 'website' })} />
              <StatCard compact icon={<ShoppingCart />} label='Can be bought now' value={String(buyable(onWebsite))} sub='Published and in stock' />
            </MetricGrid>
            {!isPublished && <p style={{ margin: 0, fontSize: 13, color: warning }}>Customers cannot see the website until it is published.</p>}
          </div>
        )}
      </SectionCard>

      <SectionCard title='How your channels work together' sub='The same rules on both channels.'>
        <ul style={{ margin: 0, paddingLeft: 18, display: 'grid', gap: 6, fontSize: 13, color: gray600 }}>
          <li><b style={{ color: navy }}>One catalogue.</b> A product is created once in Inventory and listed once; you choose the channels it is published on.</li>
          <li><b style={{ color: navy }}>One stock count.</b> A sale on either channel takes stock from the same product, checked and reduced by the server when the order is placed.</li>
          <li><b style={{ color: navy }}>One checkout.</b> Website customers pay through the CareFind checkout with Paystack; the order records which channel it came from.</li>
          <li><b style={{ color: navy }}>One order inbox.</b> Every order, from either channel, is in Orders; payments are confirmed by Paystack and the server, never by hand.</li>
        </ul>
        <p style={{ margin: '10px 0 0', fontSize: 12, color: success, display: 'flex', alignItems: 'center', gap: 6 }}>
          <CheckCircle2 size={14} aria-hidden /> Prescription-only, prescription-required and restricted products cannot be ordered online on either channel.
        </p>
      </SectionCard>
    </div>
  )
}
