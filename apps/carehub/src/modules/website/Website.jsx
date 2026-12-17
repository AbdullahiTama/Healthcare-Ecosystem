// Business website builder (Part B). Choose a template from the gallery, brand it, write the content, preview the
// draft with the products published to the website, then publish. The public site is served by CareFind at /site/<address> (and a
// subdomain or verified custom domain where configured) from the published snapshot only.
//
// Security: every write is a SECURITY DEFINER RPC that checks website_can_manage (Owner or canManageWebsite) on the
// server; the route guard and the hidden buttons are conveniences. Publishing takes the revision being previewed,
// so a teammate's later save can never be published unseen. Products come from the central catalogue by their
// publication settings (Online Store), never from a second product list.
//
// Templates (shared-website designs.js) are applied through the same save_website_draft call as the Save button: the
// server checks the permission, the business, the template key and the revision. Applying never touches the web
// address, domain, publishing status, search description, contact details, hours, enquiry settings or the business's
// own text; the draft as it was just before is kept on this device so it can be restored.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { Globe, ExternalLink, Copy, LayoutTemplate, RotateCcw } from 'lucide-react'
import {
  SECTION_LABELS, TEMPLATE_SECTIONS, applyDesign, categoryLabel, getDesign, normalizeContent, publishProblems, starterContent, suggestTemplate,
} from '@care-ecosystem/shared-website'
import { theme } from '../../styles/theme'
import {
  Button, Card, ConfirmDialog, Empty, ErrorState, GhostBtn, Inp, Loading, Pill, SectionHead, Sel, TabPanel, Tabs, TealBtn, Textarea, Toggle,
} from '../../components/ui'
import { createWebsiteRepository } from './repositories/websiteRepository'
import { createEcommerceRepository } from '../ecommerce/repositories'
import {
  DOMAIN_STATUS_LABELS, HISTORY_LABELS, domainProblem, forgetPreviousDesign, historyDetail, previewCatalogue, previousDesign, publicSiteUrl,
  rememberPreviousDesign, slugFromName, slugProblem, subdomainUrl, websiteErrorMessage, websiteStatus,
} from './services/websiteService'
import { FieldGroup, HoursEditor, ImageField, ItemsEditor, TagsEditor } from './components/EditorFields'
import EnquiriesInbox from './components/EnquiriesInbox'
import TemplateGallery from './components/TemplateGallery'
import SitePreview from './components/SitePreview'

const { gray600, gray500, border, danger, warning } = theme
// Inside every card on this page: the shared panel padding, so nothing touches the card's edge, and for the editing
// cards the shared gap between field groups.
const PANEL = { padding: theme.layout.panelPadding.default }
const FORM_PANEL = { ...PANEL, display: 'grid', gap: theme.layout.stackGap }

const TABS = [['templates', 'Templates'], ['design', 'Design'], ['content', 'Content'], ['products', 'Products'], ['preview', 'Preview'], ['enquiries', 'Enquiries'], ['publish', 'Publish']]

export default function Website({ brand, role, perms, products = [], showToast }) {
  const canManage = role === 'Owner' || !!perms?.canManageWebsite
  const repo = useMemo(() => createWebsiteRepository(), [])
  const ecommerce = useMemo(() => createEcommerceRepository(), [])
  const [params, setParams] = useSearchParams()
  const requestedTab = TABS.some(([k]) => k === params.get('tab')) ? params.get('tab') : null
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
  const [previous, setPrevious] = useState(null)
  const [confirmRestore, setConfirmRestore] = useState(false)
  // The draft revision this page last loaded or saved. A ref, because Undo runs from a toast created before the
  // apply's own save finished: it must send the newest revision, not the one its render saw.
  const revision = useRef(null)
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
      revision.current = site?.draft_revision ?? null
      setPublished(pub)
      setApproved(app?.status === 'Approved')
      setDomain(site?.custom_domain || '')
      setPrevious(previousDesign(businessId))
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

  const intro = (actions) => (
    <SectionHead title='Business website' sub='Your own site with your products, opening hours and contact details. Orders and payments run through CareFind.' actions={actions} />
  )
  if (!canManage) {
    return <div>{intro()}<Card><Empty title='No access to the website builder' description='Ask the business owner for the "Manage website" permission.' /></Card></div>
  }
  if (state.status === 'loading' || (state.status === 'ready' && !form)) return <div>{intro()}<Loading text='Loading your website…' /></div>
  if (state.status === 'unavailable') {
    return <div>{intro()}<Card><Empty icon={<Globe size={40} color={gray500} />} title='Website builder is not available yet' description='The database update for business websites has not been applied to this environment.' /></Card></div>
  }
  if (state.status === 'error') return <div>{intro()}<ErrorState message={state.error} onRetry={load} /></div>

  // A new website starts in the gallery; an existing one in Design. A link with ?tab= opens that tab.
  const tab = requestedTab || (website ? 'design' : 'templates')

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
  const upload = (kind) => (file) => repo.uploadAsset(businessId, file, kind)

  // Saves a draft (the editor's, a template applied to it, or a restored one) through save_website_draft, with the
  // revision this page loaded so a teammate's newer save is never overwritten unseen. Throws a plain message.
  async function persist(template, draft) {
    const clean = normalizeContent(draft, template)
    try {
      const saved = await repo.saveDraft({ businessId, template, slug: form.slug.trim().toLowerCase(), content: clean, baseRevision: revision.current })
      revision.current = saved.draft_revision ?? revision.current
      setWebsite((w) => ({ ...(w || {}), ...saved, business_id: businessId, template, draft: clean }))
      setForm((f) => ({ ...f, template, slug: saved.slug, content: clean }))
      setDirty(false)
      if (saved.id) setHistory(await repo.getHistory(saved.id))
    } catch (e) {
      const msg = websiteErrorMessage(e)
      if (/someone else saved/i.test(msg)) setConflict(true)
      throw new Error(msg)
    }
  }

  async function save() {
    if (slugError) { setActionError(slugError); setTab('publish'); return }
    setBusy('save'); setActionError(''); setConflict(false)
    try {
      await persist(form.template, content)
      showToast?.('Website saved', { type: 'success' })
    } catch (e) {
      setActionError(e.message)
    } finally { setBusy('') }
  }

  // Applies a gallery template to the draft and saves it. The draft as it was is kept on this device only once the
  // save succeeded, so "Restore" never offers a version that was not replaced.
  async function applyTemplate(design, { useColors, addSamples }) {
    if (slugError) throw new Error(`${slugError} Set your web address under Publish first.`)
    const before = { template: form.template, content: normalizeContent(content, form.template), label: currentDesignLabel }
    const sections = TEMPLATE_SECTIONS[design.layout] || TEMPLATE_SECTIONS.general
    const next = applyDesign({ template: form.template, content, design, useColors, addSamples, sections })
    setActionError(''); setConflict(false)
    await persist(next.template, next.content)
    if (rememberPreviousDesign(businessId, before)) setPrevious(previousDesign(businessId))
    console.info('[website] template applied', { businessId, template: design.id, layout: design.layout })
    showToast?.(`“${design.name}” applied to your draft. Publish when you are ready.`, { type: 'success', duration: 8000, actionLabel: 'Undo', onAction: () => restorePrevious(before) })
  }

  async function restorePrevious(snapshot = previous) {
    if (!snapshot) return
    setBusy('restore'); setActionError('')
    try {
      await persist(snapshot.template, snapshot.content)
      forgetPreviousDesign(businessId)
      setPrevious(null)
      setConfirmRestore(false)
      showToast?.('Your previous design is back in your draft', { type: 'success' })
    } catch (e) {
      setConfirmRestore(false)
      setActionError(e.message)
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
  const appliedDesign = getDesign(content.design?.preset)
  const layoutLabel = templates.find((t) => t.key === form.template)?.label || form.template
  const currentDesignLabel = appliedDesign ? appliedDesign.name : `${layoutLabel} (original look)`
  const previewBusiness = { name: brand.name, city: brand.city, state: brand.state }
  const previewCtx = { commerceEnabled: approved, onSearch: (search) => setPreviewQuery((q) => ({ ...q, search })), onCategory: (category) => setPreviewQuery((q) => ({ ...q, category })) }
  const canPublish = !!website && !dirty && problems.length === 0 && !slugError
  const publishBlock = !website ? 'Save your website first.' : dirty ? 'Save your changes before publishing.' : problems[0] || slugError || null

  return (
    <div>
      {intro(
        <>
          <Pill label={status.label} type={status.tone} />
          {dirty && <span role='status' style={{ fontSize: theme.type.bodySm.size, fontWeight: 600, color: theme.amberText }}>Unsaved changes</span>}
          <TealBtn type='button' onClick={save} disabled={busy === 'save' || !dirty && !!website}>{busy === 'save' ? 'Saving…' : website ? 'Save changes' : 'Create website'}</TealBtn>
        </>,
      )}
      {actionError && (
        <div role='alert' style={{ marginBottom: theme.layout.stackGap, padding: theme.space[6], borderRadius: theme.radius.md, background: theme.dangerBg, color: danger, fontSize: theme.type.body.size }}>
          {actionError}
          {conflict && <> <GhostBtn type='button' onClick={load}>Reload the latest version</GhostBtn> <span style={{ color: gray600 }}>(your unsaved edits will be lost)</span></>}
        </div>
      )}
      <Tabs label='Website builder' idPrefix='website' tabs={TABS.map(([key, label]) => ({ key, label }))} value={tab} onChange={setTab} />

      <TabPanel id={tab} idPrefix='website'>
        {tab === 'templates' && (
          <div style={{ display: 'grid', gap: theme.layout.stackGap }}>
            <Card style={{ display: 'flex', gap: theme.space[8], alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', padding: theme.layout.panelPadding.default }}>
              <div style={{ display: 'flex', gap: theme.space[6], alignItems: 'center', minWidth: 0 }}>
                <LayoutTemplate size={22} aria-hidden='true' color={theme.tealDeep} style={{ flex: 'none' }} />
                <div>
                  <h3 style={{ margin: 0, fontSize: theme.type.h3.size, fontWeight: theme.type.h3.weight, color: theme.textDark }}>Your template: {currentDesignLabel}</h3>
                  <p style={{ margin: `${theme.space[1]}px 0 0`, fontSize: theme.type.bodySm.size, color: gray600 }}>
                    {appliedDesign ? `${categoryLabel(appliedDesign.category)} · applied to your draft.` : 'Choose a template below to change the look. Your content is kept.'} Your public site changes only when you publish.
                  </p>
                </div>
              </div>
              {previous && (
                <Button variant='ghost' size='sm' leftIcon={<RotateCcw size={15} aria-hidden='true' />} onClick={() => setConfirmRestore(true)} disabled={busy === 'restore'}>
                  Restore previous design
                </Button>
              )}
            </Card>
            <TemplateGallery businessType={brand.business_type} template={form.template} content={content} business={previewBusiness}
              catalogue={catalogue} ctx={previewCtx} dirty={dirty} onApply={applyTemplate} />
          </div>
        )}

        {tab === 'design' && (
          <Card style={FORM_PANEL}>
            <FieldGroup title='Template' description='The layout and look of your site. Your content is kept when you change it.'>
              <div style={{ display: 'flex', gap: theme.space[6], alignItems: 'center', flexWrap: 'wrap' }}>
                <p style={{ margin: 0, fontSize: theme.type.body.size }}><strong>{currentDesignLabel}</strong></p>
                <GhostBtn type='button' onClick={() => setTab('templates')}>Browse templates</GhostBtn>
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
          <Card style={FORM_PANEL}>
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
          <Card style={FORM_PANEL}>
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
          <Card style={PANEL}>
            <p style={{ margin: `0 0 ${theme.space[6]}px`, fontSize: theme.type.body.size, color: gray600 }}>Preview of your {dirty ? 'unsaved ' : ''}draft. Ordering and enquiries are turned off here.</p>
            <SitePreview title='Website preview' template={form.template} content={content} business={previewBusiness} catalogue={catalogue} ctx={previewCtx}
              device={device} onDeviceChange={setDevice} />
          </Card>
        )}

        {tab === 'enquiries' && <Card style={PANEL}>{website ? <EnquiriesInbox repo={repo} businessId={businessId} showToast={showToast} /> : <Empty title='No website yet' description='Create and publish your website to receive enquiries.' />}</Card>}

        {tab === 'publish' && (
          <div style={{ display: 'grid', gap: theme.layout.stackGap }}>
            <Card style={FORM_PANEL}>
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
            <Card style={PANEL}>
              <h3 style={{ margin: '0 0 10px', fontSize: theme.type.h3.size, fontWeight: theme.type.h3.weight }}>History</h3>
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
      </TabPanel>

      <ConfirmDialog show={confirmRestore} onClose={() => setConfirmRestore(false)} onConfirm={() => restorePrevious()} danger={false}
        title='Restore your previous design?' confirmLabel='Restore' busy={busy === 'restore'} busyLabel='Restoring…'
        consequence={previous && (
          <p style={{ margin: 0 }}>Your draft goes back to how it was before you last applied a template ({previous.label || 'previous design'}, saved {new Date(previous.savedAt).toLocaleString('en-NG', { dateStyle: 'medium', timeStyle: 'short' })}). Text you changed since then is replaced too. Your public site does not change until you publish.</p>
        )} />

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
