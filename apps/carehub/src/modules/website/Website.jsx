// Business website builder (Part B). Choose a template, brand it, write the content, preview the draft with the
// products published to the website, then publish. The public site is served by CareFind at /site/<address> (and a
// subdomain or verified custom domain where configured) from the published snapshot only.
//
// Security: every write is a SECURITY DEFINER RPC that checks website_can_manage (Owner or canManageWebsite) on the
// server; the route guard and the hidden buttons are conveniences. Publishing takes the revision being previewed,
// so a teammate's later save can never be published unseen. Products come from the central catalogue by their
// publication settings (Online Store), never from a second product list.
import { useCallback, useEffect, useMemo, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { Globe, ExternalLink, Copy } from 'lucide-react'
import {
  DEFAULT_COLORS, SECTION_LABELS, TEMPLATE_SECTIONS, WebsiteRenderer, normalizeContent, publishProblems, starterContent, suggestTemplate,
} from '@care-ecosystem/shared-website'
import { theme } from '../../styles/theme'
import { Card, ConfirmDialog, Empty, ErrorState, GhostBtn, Inp, Loading, Pill, Sel, TealBtn, Textarea, Toggle } from '../../components/ui'
import { createWebsiteRepository } from './repositories/websiteRepository'
import { createEcommerceRepository } from '../ecommerce/repositories'
import {
  DOMAIN_STATUS_LABELS, HISTORY_LABELS, domainProblem, historyDetail, previewCatalogue, publicSiteUrl, slugFromName, slugProblem,
  subdomainUrl, websiteErrorMessage, websiteStatus,
} from './services/websiteService'
import { FieldGroup, HoursEditor, ImageField, ItemsEditor, TagsEditor } from './components/EditorFields'
import EnquiriesInbox from './components/EnquiriesInbox'

const { gray600, gray500, border, tealDeep, danger, warning } = theme

const TABS = [['design', 'Design'], ['content', 'Content'], ['products', 'Products'], ['preview', 'Preview'], ['enquiries', 'Enquiries'], ['publish', 'Publish']]

export default function Website({ brand, role, perms, products = [], showToast }) {
  const canManage = role === 'Owner' || !!perms?.canManageWebsite
  const repo = useMemo(() => createWebsiteRepository(), [])
  const ecommerce = useMemo(() => createEcommerceRepository(), [])
  const [params, setParams] = useSearchParams()
  const tab = TABS.some(([k]) => k === params.get('tab')) ? params.get('tab') : 'design'
  const setTab = (k) => setParams((p) => { const n = new URLSearchParams(p); n.set('tab', k); return n }, { replace: true })

  const [state, setState] = useState({ status: 'loading', error: '' })
  const [templates, setTemplates] = useState([])
  const [website, setWebsite] = useState(null)
  const [history, setHistory] = useState([])
  const [form, setForm] = useState(null)
  const [dirty, setDirty] = useState(false)
  const [busy, setBusy] = useState('')
  const [actionError, setActionError] = useState('')
  const [conflict, setConflict] = useState(false)
  const [published, setPublished] = useState({ listings: [], images: [] })
  const [approved, setApproved] = useState(false)
  const [previewQuery, setPreviewQuery] = useState({ search: '', category: '' })
  const [device, setDevice] = useState('desktop')
  const [confirmUnpublish, setConfirmUnpublish] = useState(false)
  const [unpublishReason, setUnpublishReason] = useState('')
  const [domain, setDomain] = useState('')

  const businessId = brand?.id

  const load = useCallback(async () => {
    if (!businessId || !canManage) return
    setState({ status: 'loading', error: '' })
    try {
      const [tpl, site, pub, app] = await Promise.all([
        repo.getTemplates(), repo.getWebsite(businessId), repo.getPublishedListings(businessId), ecommerce.getApplication(businessId),
      ])
      if (site?.unavailable) { setState({ status: 'unavailable', error: '' }); return }
      setTemplates(tpl)
      setWebsite(site)
      setPublished(pub)
      setApproved(app?.status === 'Approved')
      setDomain(site?.custom_domain || '')
      if (site) {
        setForm({ template: site.template, slug: site.slug, content: normalizeContent(site.draft, site.template) })
        setHistory(await repo.getHistory(site.id))
      } else {
        const template = suggestTemplate(brand.business_type)
        setForm({ template, slug: slugFromName(brand.name), content: starterContent(template, brand) })
        setHistory([])
      }
      setDirty(false)
      setConflict(false)
      setState({ status: 'ready', error: '' })
    } catch (e) {
      console.error('[website] load failed', e)
      setState({ status: 'error', error: websiteErrorMessage(e) })
    }
  }, [businessId, canManage, repo, ecommerce, brand])

  useEffect(() => { load() }, [load])

  // Warn before leaving with unsaved changes.
  useEffect(() => {
    if (!dirty) return undefined
    const warn = (e) => { e.preventDefault(); e.returnValue = '' }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [dirty])

  if (!canManage) {
    return <Card><Empty title='No access to the website builder' description='Ask the business owner for the "Manage website" permission.' /></Card>
  }
  if (state.status === 'loading' || (state.status === 'ready' && !form)) return <Loading text='Loading your website…' />
  if (state.status === 'unavailable') {
    return <Card><Empty icon={<Globe size={40} color={gray500} />} title='Website builder is not available yet' description='The database update for business websites has not been applied to this environment.' /></Card>
  }
  if (state.status === 'error') return <ErrorState message={state.error} onRetry={load} />

  const content = form.content
  const sections = new Set(TEMPLATE_SECTIONS[form.template] || TEMPLATE_SECTIONS.general)
  const status = websiteStatus(website)
  const problems = publishProblems(content)
  const slugError = slugProblem(form.slug)
  const has = (s) => sections.has(s)

  const update = (patch) => { setForm((f) => ({ ...f, ...patch })); setDirty(true) }
  const setContent = (path, value) => {
    setForm((f) => {
      const next = structuredClone(f.content)
      let o = next
      for (const k of path.slice(0, -1)) o = o[k]
      o[path[path.length - 1]] = value
      return { ...f, content: next }
    })
    setDirty(true)
  }
  const chooseTemplate = (key) => {
    const was = DEFAULT_COLORS[form.template]
    const branding = content.branding.primaryColor === was?.primaryColor && content.branding.accentColor === was?.accentColor
      ? { ...content.branding, ...DEFAULT_COLORS[key] } : content.branding
    update({ template: key, content: { ...content, branding, enquiries: { ...content.enquiries, appointments: key === 'hospital' || content.enquiries.appointments } } })
  }
  const upload = (kind) => (file) => repo.uploadAsset(businessId, file, kind)

  async function save() {
    if (slugError) { setActionError(slugError); setTab('publish'); return }
    setBusy('save'); setActionError(''); setConflict(false)
    try {
      const clean = normalizeContent(content, form.template)
      const saved = await repo.saveDraft({ businessId, template: form.template, slug: form.slug.trim().toLowerCase(), content: clean, baseRevision: website?.draft_revision ?? null })
      setWebsite((w) => ({ ...(w || {}), ...saved, business_id: businessId, draft: clean }))
      setForm((f) => ({ ...f, slug: saved.slug, content: clean }))
      setDirty(false)
      if (saved.id) setHistory(await repo.getHistory(saved.id))
      showToast?.('Website saved', { type: 'success' })
    } catch (e) {
      const msg = websiteErrorMessage(e)
      if (/someone else saved/i.test(msg)) setConflict(true)
      setActionError(msg)
    } finally { setBusy('') }
  }

  async function publish() {
    setBusy('publish'); setActionError('')
    try {
      await repo.publish(businessId, website.draft_revision)
      showToast?.('Your website is live', { type: 'success' })
      await load()
    } catch (e) { setActionError(websiteErrorMessage(e)) } finally { setBusy('') }
  }

  async function unpublish() {
    setBusy('unpublish'); setActionError('')
    try {
      await repo.unpublish(businessId, unpublishReason.trim())
      setConfirmUnpublish(false); setUnpublishReason('')
      showToast?.('Your website is offline. Your content is kept.', { type: 'success' })
      await load()
    } catch (e) { setActionError(websiteErrorMessage(e)) } finally { setBusy('') }
  }

  async function saveDomain() {
    const problem = domainProblem(domain)
    if (problem) { setActionError(problem); return }
    setBusy('domain'); setActionError('')
    try {
      await repo.requestDomain(businessId, domain.trim().toLowerCase())
      showToast?.(domain.trim() ? 'Domain requested. We will verify it before it goes live.' : 'Custom domain removed', { type: 'success' })
      await load()
    } catch (e) { setActionError(websiteErrorMessage(e)) } finally { setBusy('') }
  }

  const catalogue = previewCatalogue({ ...published, products, ...previewQuery, vendorApproved: approved })
  const siteUrl = website?.slug ? publicSiteUrl(website.slug) : ''
  const subUrl = website?.slug ? subdomainUrl(website.slug) : ''
  const canPublish = !!website && !dirty && problems.length === 0 && !slugError
  const publishBlock = !website ? 'Save your website first.' : dirty ? 'Save your changes before publishing.' : problems[0] || slugError || null

  return (
    <div style={{ display: 'grid', gap: 16 }}>
      <Card>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
          <div>
            <h1 style={{ margin: 0, fontSize: 20, display: 'flex', alignItems: 'center', gap: 8 }}><Globe size={20} aria-hidden color={tealDeep} /> Business website</h1>
            <p style={{ margin: '4px 0 0', fontSize: 13, color: gray600 }}>Your own site with your products, opening hours and contact details. Orders and payments run through CareFind.</p>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            <Pill label={status.label} type={status.tone} />
            {dirty && <span role='status' style={{ fontSize: 12, color: warning }}>Unsaved changes</span>}
            <TealBtn type='button' onClick={save} disabled={busy === 'save' || !dirty && !!website}>{busy === 'save' ? 'Saving…' : website ? 'Save changes' : 'Create website'}</TealBtn>
          </div>
        </div>
        {actionError && (
          <div role='alert' style={{ marginTop: 12, padding: 12, borderRadius: 10, background: theme.dangerBg, color: danger, fontSize: 13 }}>
            {actionError}
            {conflict && <> <GhostBtn type='button' onClick={load}>Reload the latest version</GhostBtn> <span style={{ color: gray600 }}>(your unsaved edits will be lost)</span></>}
          </div>
        )}
        <div role='tablist' aria-label='Website builder' style={{ display: 'flex', gap: 4, marginTop: 14, overflowX: 'auto', borderBottom: `1px solid ${border}` }}>
          {TABS.map(([k, label]) => (
            <button key={k} role='tab' id={`tab-${k}`} aria-selected={tab === k} aria-controls={`panel-${k}`} type='button' onClick={() => setTab(k)}
              style={{ flex: 'none', padding: '10px 14px', border: 0, background: 'none', cursor: 'pointer', fontWeight: tab === k ? 700 : 500, color: tab === k ? tealDeep : gray600, borderBottom: `2px solid ${tab === k ? tealDeep : 'transparent'}` }}>
              {label}
            </button>
          ))}
        </div>
      </Card>

      <div role='tabpanel' id={`panel-${tab}`} aria-labelledby={`tab-${tab}`}>
        {tab === 'design' && (
          <Card>
            <FieldGroup title='Template' description='Each template has its own layout and sections for your kind of business. You can switch at any time; your content is kept.'>
              <div role='radiogroup' aria-label='Template' style={{ display: 'grid', gap: 10, gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))' }}>
                {(templates.length ? templates : Object.keys(TEMPLATE_SECTIONS).map((key) => ({ key, label: key }))).map((t) => (
                  <label key={t.key} style={{ display: 'block', padding: 12, borderRadius: 10, cursor: 'pointer', border: `2px solid ${form.template === t.key ? tealDeep : border}` }}>
                    <input type='radio' name='website-template' value={t.key} checked={form.template === t.key} onChange={() => chooseTemplate(t.key)} style={{ marginRight: 8 }} />
                    <strong>{t.label}</strong>
                    {t.description && <span style={{ display: 'block', fontSize: 12, color: gray600, marginTop: 4 }}>{t.description}</span>}
                  </label>
                ))}
              </div>
            </FieldGroup>
            <FieldGroup title='Brand'>
              <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap' }}>
                {[['primaryColor', 'Main colour'], ['accentColor', 'Accent colour']].map(([k, label]) => (
                  <label key={k} style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13 }}>
                    <input type='color' value={content.branding[k]} onChange={(e) => setContent(['branding', k], e.target.value)} aria-label={label} /> {label} <code>{content.branding[k]}</code>
                  </label>
                ))}
              </div>
              <ImageField label='Logo' value={content.branding.logoUrl} onChange={(v) => setContent(['branding', 'logoUrl'], v)} onUpload={upload('logo')} hint='Square or wide, PNG with a transparent background works best.' />
              <ImageField label='Cover image' value={content.branding.coverUrl} onChange={(v) => setContent(['branding', 'coverUrl'], v)} onUpload={upload('cover')} hint='Wide photo, at least 1600 px across.' />
              {form.template === 'cosmetics' && (
                <ItemsEditor label='Banner slides' items={content.branding.banners} onChange={(v) => setContent(['branding', 'banners'], v)} fields={['imageUrl', 'title', 'subtitle']} labels={{ subtitle: 'Subtitle' }} max={6} addLabel='Add slide' onUpload={upload('banner')} />
              )}
            </FieldGroup>
            <FieldGroup title='About'>
              <Inp label='Headline' value={content.about.headline} onChange={(v) => setContent(['about', 'headline'], v)} maxLength={120} />
              <Inp label='Tagline' value={content.about.tagline} onChange={(v) => setContent(['about', 'tagline'], v)} maxLength={600} />
              <Textarea label='Description' value={content.about.description} onChange={(v) => setContent(['about', 'description'], v)} rows={5} maxLength={2400} />
              {form.template === 'manufacturer' && <Inp label='Year established' value={content.about.established} onChange={(v) => setContent(['about', 'established'], v)} maxLength={4} inputMode='numeric' />}
              <Inp label='Search engine description' value={content.seo.description} onChange={(v) => setContent(['seo', 'description'], v)} maxLength={160} helperText='Up to 160 characters, shown in search results.' />
            </FieldGroup>
          </Card>
        )}

        {tab === 'content' && (
          <Card>
            <FieldGroup title='Contact and location' description='At least one of phone, WhatsApp or email is needed to publish.'>
              <div style={{ display: 'grid', gap: 12, gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))' }}>
                <Inp label='Phone' value={content.contact.phone} onChange={(v) => setContent(['contact', 'phone'], v)} type='tel' />
                <Inp label='WhatsApp' value={content.contact.whatsapp} onChange={(v) => setContent(['contact', 'whatsapp'], v)} type='tel' />
                <Inp label='Email' value={content.contact.email} onChange={(v) => setContent(['contact', 'email'], v)} type='email' />
              </div>
              <Inp label='Address' value={content.contact.address} onChange={(v) => setContent(['contact', 'address'], v)} />
              <div style={{ display: 'grid', gap: 12, gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))' }}>
                <Inp label='City' value={content.contact.city} onChange={(v) => setContent(['contact', 'city'], v)} />
                <Inp label='State' value={content.contact.state} onChange={(v) => setContent(['contact', 'state'], v)} />
                <Inp label='Map link (optional)' value={content.contact.mapUrl} onChange={(v) => setContent(['contact', 'mapUrl'], v)} placeholder='https://maps.google.com/…' />
              </div>
            </FieldGroup>
            <FieldGroup title='Opening hours'>
              <HoursEditor hours={content.hours} onChange={(h) => setContent(['hours'], { ...h, note: content.hours.note })} />
              <Inp label='Hours note' value={content.hours.note} onChange={(v) => setContent(['hours', 'note'], v)} placeholder='e.g. Open on public holidays 10:00–16:00' />
            </FieldGroup>
            {has('emergency') && (
              <FieldGroup title={SECTION_LABELS.emergency} description='Shown at the very top of every page.'>
                <Inp label='Emergency phone' value={content.emergency.phone} onChange={(v) => setContent(['emergency', 'phone'], v)} type='tel' />
                <Inp label='Emergency note' value={content.emergency.note} onChange={(v) => setContent(['emergency', 'note'], v)} placeholder='e.g. 24-hour accident and emergency' />
              </FieldGroup>
            )}
            {(has('services')) && <FieldGroup title={SECTION_LABELS.services}><ItemsEditor label='Services' items={content.services} onChange={(v) => setContent(['services'], v)} addLabel='Add service' /></FieldGroup>}
            {has('departments') && <FieldGroup title={SECTION_LABELS.departments}><ItemsEditor label='Departments' items={content.departments} onChange={(v) => setContent(['departments'], v)} addLabel='Add department' /></FieldGroup>}
            {has('team') && <FieldGroup title={SECTION_LABELS.team} description='Only add people who have agreed to appear on your website.'><ItemsEditor label='Team members' items={content.team} onChange={(v) => setContent(['team'], v)} fields={['name', 'role', 'imageUrl']} addLabel='Add person' onUpload={upload('team')} /></FieldGroup>}
            {(has('insurance') || has('facilities')) && (
              <FieldGroup title='Insurance and facilities'>
                <TagsEditor label={SECTION_LABELS.insurance} items={content.insurance} onChange={(v) => setContent(['insurance'], v)} placeholder='e.g. NHIA' />
                <TagsEditor label={SECTION_LABELS.facilities} items={content.facilities} onChange={(v) => setContent(['facilities'], v)} placeholder='e.g. 24-hour laboratory' />
              </FieldGroup>
            )}
            {has('portfolio') && <FieldGroup title={SECTION_LABELS.portfolio}><ItemsEditor label='Product ranges' items={content.portfolio} onChange={(v) => setContent(['portfolio'], v)} fields={['title', 'description', 'imageUrl']} max={12} addLabel='Add range' onUpload={upload('range')} /></FieldGroup>}
            {has('capabilities') && <FieldGroup title={SECTION_LABELS.capabilities}><ItemsEditor label='Capabilities' items={content.capabilities} onChange={(v) => setContent(['capabilities'], v)} max={12} addLabel='Add capability' /></FieldGroup>}
            {has('certifications') && <FieldGroup title={SECTION_LABELS.certifications} description='Shown as stated by your business. Only list registrations you hold.'><ItemsEditor label='Certifications' items={content.certifications} onChange={(v) => setContent(['certifications'], v)} max={12} addLabel='Add certification' /></FieldGroup>}
            {has('distribution') && (
              <FieldGroup title={SECTION_LABELS.distribution}>
                <TagsEditor label='Regions served' items={content.distribution.regions} onChange={(v) => setContent(['distribution', 'regions'], v)} placeholder='e.g. Lagos' />
                <Inp label='Distribution note' value={content.distribution.note} onChange={(v) => setContent(['distribution', 'note'], v)} />
              </FieldGroup>
            )}
            {has('collections') && <FieldGroup title={SECTION_LABELS.collections} description='Shop category links a collection to the products in that Online Store category.'><ItemsEditor label='Collections' items={content.collections} onChange={(v) => setContent(['collections'], v)} fields={['title', 'description', 'category', 'imageUrl']} max={12} addLabel='Add collection' onUpload={upload('collection')} /></FieldGroup>}
            {has('concerns') && <FieldGroup title={SECTION_LABELS.concerns}><TagsEditor label='Concerns' items={content.concerns} onChange={(v) => setContent(['concerns'], v)} placeholder='e.g. Acne' /></FieldGroup>}
            {has('health_tips') && <FieldGroup title={SECTION_LABELS.health_tips} description='General information only, not individual medical advice.'><ItemsEditor label='Health tips' items={content.health_tips} onChange={(v) => setContent(['health_tips'], v)} fields={['title', 'body']} max={6} addLabel='Add tip' /></FieldGroup>}
            {has('social') && (
              <FieldGroup title={SECTION_LABELS.social}>
                {['instagram', 'facebook', 'tiktok', 'x', 'youtube'].map((k) => <Inp key={k} label={k === 'x' ? 'X' : k[0].toUpperCase() + k.slice(1)} value={content.social[k]} onChange={(v) => setContent(['social', k], v)} placeholder='https://' />)}
              </FieldGroup>
            )}
            <FieldGroup title={SECTION_LABELS.promotions} description='Announcements and offers. Prices charged at checkout are the product prices in your Online Store.'>
              <ItemsEditor label='Promotions' items={content.promotions} onChange={(v) => setContent(['promotions'], v)} fields={['title', 'body', 'startsOn', 'endsOn']} max={6} addLabel='Add promotion' />
            </FieldGroup>
            <FieldGroup title={SECTION_LABELS.testimonials} description='Only publish testimonials you have permission to share.'>
              <ItemsEditor label='Testimonials' items={content.testimonials} onChange={(v) => setContent(['testimonials'], v)} fields={['quote', 'author']} max={12} addLabel='Add testimonial' />
              <Toggle label='Show my CareFind reviews' desc='Ratings and comments from CareFind customers, without their names.' value={content.showReviews} onChange={(v) => setContent(['showReviews'], v)} />
            </FieldGroup>
            <FieldGroup title='Enquiries'>
              <Toggle label='Accept enquiries from the website' desc='Visitors can send you a message; you see it under Enquiries.' value={content.enquiries.enabled} onChange={(v) => setContent(['enquiries', 'enabled'], v)} />
              <Toggle label='Accept appointment requests' desc='Visitors can ask for an appointment date; you confirm by phone or email.' value={content.enquiries.appointments} onChange={(v) => setContent(['enquiries', 'appointments'], v)} />
            </FieldGroup>
          </Card>
        )}

        {tab === 'products' && (
          <Card>
            <FieldGroup title='Products on your website' description='Your website shows the products you publish to the website in Online Store, from the same catalogue as your inventory and CareFind. Prices, stock and images update everywhere at once.'>
              <Toggle label='Show the products section' value={content.products.show} onChange={(v) => setContent(['products', 'show'], v)} />
              <Inp label='Section title' value={content.products.title} onChange={(v) => setContent(['products', 'title'], v)} placeholder='e.g. Shop our pharmacy' maxLength={80} />
              {!approved && <p role='status' style={{ margin: 0, color: warning, fontSize: 13 }}>Online ordering needs an approved Online Store. Until then, no products show on your website.</p>}
              <p style={{ margin: 0, fontSize: 13 }}><strong>{catalogue.total}</strong> product{catalogue.total === 1 ? '' : 's'} published to the website{catalogue.total === 0 ? '. Choose “Website only” or “CareFind and website” for a product in Online Store.' : '.'}</p>
              <p style={{ margin: 0, fontSize: 12, color: gray500 }}>Prescription-only and restricted products never appear on websites.</p>
              <div><Link to='/dashboard/ecommerce'>Manage publication in Online Store</Link></div>
            </FieldGroup>
          </Card>
        )}

        {tab === 'preview' && (
          <Card>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap', marginBottom: 12 }}>
              <p style={{ margin: 0, fontSize: 13, color: gray600 }}>Preview of your {dirty ? 'unsaved ' : ''}draft. Ordering and enquiries are turned off here.</p>
              <div role='group' aria-label='Preview width' style={{ display: 'flex', gap: 6 }}>
                {[['desktop', 'Desktop'], ['mobile', 'Mobile']].map(([k, label]) => (
                  <GhostBtn key={k} type='button' aria-pressed={device === k} onClick={() => setDevice(k)} style={{ fontWeight: device === k ? 700 : 400 }}>{label}</GhostBtn>
                ))}
              </div>
            </div>
            <div style={{ border: `1px solid ${border}`, borderRadius: 12, overflow: 'auto', maxHeight: '75vh', margin: '0 auto', width: device === 'mobile' ? 390 : '100%', maxWidth: '100%' }}>
              <WebsiteRenderer template={form.template} content={content} business={{ name: brand.name, city: brand.city, state: brand.state }}
                catalogue={catalogue} reviews={null}
                ctx={{ mode: 'preview', commerceEnabled: approved, onSearch: (search) => setPreviewQuery((q) => ({ ...q, search })), onCategory: (category) => setPreviewQuery((q) => ({ ...q, category })) }} />
            </div>
          </Card>
        )}

        {tab === 'enquiries' && <Card>{website ? <EnquiriesInbox repo={repo} businessId={businessId} showToast={showToast} /> : <Empty title='No website yet' description='Create and publish your website to receive enquiries.' />}</Card>}

        {tab === 'publish' && (
          <div style={{ display: 'grid', gap: 16 }}>
            <Card>
              <FieldGroup title='Web address'>
                <Inp label='Address' value={form.slug} onChange={(v) => update({ slug: v.toLowerCase().replace(/\s+/g, '-') })} error={slugError || undefined}
                  helperText={`Your site: ${publicSiteUrl(form.slug || 'your-name')}`} maxLength={48} />
                {siteUrl && status.key === 'published' && (
                  <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', fontSize: 13 }}>
                    <a href={siteUrl} target='_blank' rel='noopener noreferrer' style={{ display: 'inline-flex', gap: 4, alignItems: 'center' }}>{siteUrl} <ExternalLink size={12} aria-hidden /></a>
                    <GhostBtn type='button' onClick={() => navigator.clipboard?.writeText(siteUrl).then(() => showToast?.('Link copied', { type: 'success' }), () => {})}><Copy size={14} /> Copy link</GhostBtn>
                    {subUrl && <a href={subUrl} target='_blank' rel='noopener noreferrer'>{subUrl}</a>}
                  </div>
                )}
              </FieldGroup>
              <FieldGroup title='Publish' description='Publishing makes the saved version public. Later edits stay private until you publish again.'>
                {problems.length > 0 && <ul style={{ margin: 0, paddingLeft: 18, color: warning, fontSize: 13 }}>{problems.map((p) => <li key={p}>{p}</li>)}</ul>}
                <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
                  <TealBtn type='button' onClick={publish} disabled={!canPublish || busy === 'publish' || (status.key === 'published' && !status.changes)}>
                    {busy === 'publish' ? 'Publishing…' : status.key === 'published' ? 'Publish changes' : 'Publish website'}
                  </TealBtn>
                  {status.key === 'published' && <GhostBtn type='button' onClick={() => setConfirmUnpublish(true)} disabled={busy === 'unpublish'}>Unpublish</GhostBtn>}
                  {publishBlock && <span style={{ fontSize: 12, color: gray600 }}>{publishBlock}</span>}
                </div>
              </FieldGroup>
              <FieldGroup title='Custom domain (optional)' description='Point your domain at CareFind (your account manager sends the DNS records), then request it here. It goes live only after the platform team verifies it.'>
                <div style={{ display: 'flex', gap: 10, alignItems: 'flex-end', flexWrap: 'wrap' }}>
                  <div style={{ flex: 1, minWidth: 220 }}><Inp label='Domain' value={domain} onChange={setDomain} placeholder='www.yourbusiness.ng' error={domainProblem(domain) || undefined} /></div>
                  <GhostBtn type='button' onClick={saveDomain} disabled={!website || busy === 'domain' || domain.trim().toLowerCase() === (website?.custom_domain || '')}>{domain.trim() ? 'Request domain' : 'Remove domain'}</GhostBtn>
                </div>
                {website?.custom_domain && <p style={{ margin: 0, fontSize: 13 }}>{website.custom_domain}: <strong>{DOMAIN_STATUS_LABELS[website.custom_domain_status] || website.custom_domain_status}</strong></p>}
              </FieldGroup>
            </Card>
            <Card>
              <h2 style={{ margin: '0 0 10px', fontSize: 15 }}>History</h2>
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
        )}
      </div>

      <ConfirmDialog show={confirmUnpublish} onClose={() => setConfirmUnpublish(false)} onConfirm={unpublish} title='Take your website offline?' confirmLabel={busy === 'unpublish' ? 'Unpublishing…' : 'Unpublish'}
        consequence={(
          <div>
            <p style={{ marginTop: 0 }}>Visitors will see that the site is unavailable. Your content, products and orders are kept, and you can publish again at any time.</p>
            <Sel label='Reason (optional)' value={unpublishReason} onChange={setUnpublishReason} placeholder='No reason' options={[{ value: '', label: 'No reason' }, 'Updating content', 'Temporarily closed', 'Moving to another website', 'Other']} />
          </div>
        )} />
    </div>
  )
}
