// Business website builder (Part B). A business with no website is guided through five steps (design, business
// information, products and services, preview, publish); a business with one gets a management view: Overview,
// Design and content, Products, Preview, Enquiries, Domain and publishing. The public site is served by CareFind at
// /site/<address> (and a subdomain or verified custom domain where configured) from the published snapshot only.
//
// Security: every write is a SECURITY DEFINER RPC that checks website_can_manage (Owner or canManageWebsite) on the
// server; the route guard and the hidden buttons are conveniences. Publishing takes the revision being previewed,
// so a teammate's later save can never be published unseen. Products come from the central catalogue by their
// publication settings (Commerce, Products), never from a second product list.
import { useCallback, useEffect, useMemo, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { Globe } from 'lucide-react'
import { TEMPLATE_SECTIONS, normalizeContent, publishProblems, starterContent, suggestTemplate } from '@care-ecosystem/shared-website'
import { theme } from '../../styles/theme'
import { Card, ConfirmDialog, Empty, ErrorState, GhostBtn, Loading, Pill, Sel, TealBtn } from '../../components/ui'
import { createWebsiteRepository } from './repositories/websiteRepository'
import { createEcommerceRepository, mergeInventoryStatus } from '../ecommerce/repositories'
import { domainProblem, previewCatalogue, publicSiteUrl, slugFromName, slugProblem, subdomainUrl, websiteErrorMessage, websiteStatus } from './services/websiteService'
import { applyTemplateToContent, websiteReadiness } from './services/readiness'
import EnquiriesInbox from './components/EnquiriesInbox'
import DesignContentPanel from './components/DesignContentPanel'
import PublishingPanel from './components/PublishingPanel'
import SitePreview from './components/SitePreview'
import ApplyTemplateDialog from './components/ApplyTemplateDialog'
import SetupWizard from './components/SetupWizard'
import WebsiteOverview from './components/WebsiteOverview'
import WebsiteProductsPanel from './components/WebsiteProductsPanel'

const { gray600, border, tealDeep, danger, warning } = theme

const TABS = [['overview', 'Overview'], ['design', 'Design and content'], ['products', 'Products'], ['preview', 'Preview'], ['enquiries', 'Enquiries'], ['publish', 'Domain and publishing']]
// links written before the tabs were merged
const LEGACY_TABS = { content: 'design' }

export default function Website({ brand, role, perms, products = [], showToast }) {
  const canManage = role === 'Owner' || !!perms?.canManageWebsite
  const repo = useMemo(() => createWebsiteRepository(), [])
  const ecommerce = useMemo(() => createEcommerceRepository(), [])
  const [params, setParams] = useSearchParams()
  const asked = LEGACY_TABS[params.get('tab')] || params.get('tab')
  const tab = TABS.some(([k]) => k === asked) ? asked : 'overview'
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
  const [confirmUnpublish, setConfirmUnpublish] = useState(false)
  const [unpublishReason, setUnpublishReason] = useState('')
  const [domain, setDomain] = useState('')
  // the guided setup: on for a business that had no website when the page opened, until it publishes or opts out
  const [wizard, setWizard] = useState(false)
  const [step, setStep] = useState('design')
  const [focusSection, setFocusSection] = useState('')
  const [templateDialog, setTemplateDialog] = useState('')
  const [listingRows, setListingRows] = useState({ status: 'idle', rows: [], error: '' })
  const [newEnquiries, setNewEnquiries] = useState(null)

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
        setWizard(true)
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

  // The listed products and their channels, read when the products view opens.
  const showsProducts = state.status === 'ready' && (wizard ? step === 'products' : tab === 'products')
  const loadListings = useCallback(async () => {
    setListingRows((s) => ({ ...s, status: 'loading', error: '' }))
    try {
      const listings = await ecommerce.getListings(businessId)
      setListingRows({ status: 'ready', rows: mergeInventoryStatus(products, listings).filter((r) => r.ecommerce), error: '' })
    } catch (e) {
      console.error('[website] listings load failed', e)
      setListingRows({ status: 'error', rows: [], error: 'Could not load your listed products.' })
    }
  }, [ecommerce, businessId, products])
  useEffect(() => { if (showsProducts && listingRows.status === 'idle') loadListings() }, [showsProducts, listingRows.status, loadListings])

  // New enquiries for the overview.
  useEffect(() => {
    if (state.status !== 'ready' || !website?.id || wizard) return
    let live = true
    repo.listEnquiries(businessId, { status: 'new', limit: 100 })
      .then((rows) => { if (live) setNewEnquiries((rows || []).length) })
      .catch((e) => { console.error('[website] enquiry count failed', e); if (live) setNewEnquiries(null) })
    return () => { live = false }
  }, [state.status, website?.id, wizard, repo, businessId])

  if (!canManage) {
    return <Card><Empty title='No access to the website builder' description='Ask the business owner for the "Manage website" permission.' /></Card>
  }
  if (state.status === 'loading' || (state.status === 'ready' && !form)) return <Loading text='Loading your website…' />
  if (state.status === 'unavailable') {
    return <Card><Empty icon={<Globe size={40} color={theme.gray500} />} title='Website builder is not available yet' description='The database update for business websites has not been applied to this environment.' /></Card>
  }
  if (state.status === 'error') return <ErrorState message={state.error} onRetry={load} />

  const content = form.content
  const sections = new Set(TEMPLATE_SECTIONS[form.template] || TEMPLATE_SECTIONS.general)
  const status = websiteStatus(website)
  const problems = publishProblems(content)
  const slugError = slugProblem(form.slug)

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
  const applyTemplate = (key) => {
    if (key !== form.template) update({ template: key, content: applyTemplateToContent(content, form.template, key) })
    setTemplateDialog('')
  }
  // Before the first save there is nothing to lose: the choice applies at once. Afterwards it is previewed first.
  const chooseTemplate = (key) => (website ? setTemplateDialog(key) : applyTemplate(key))
  const upload = (kind) => (file) => repo.uploadAsset(businessId, file, kind)
  const onSlugChange = (v) => update({ slug: v.toLowerCase().replace(/\s+/g, '-') })
  const goTo = (target, field) => {
    if (target === 'publish' || TABS.some(([k]) => k === target)) setTab(target)
    setFocusSection(field || '')
  }

  async function save() {
    if (slugError) { setActionError(slugError); if (wizard) setStep('publish'); else setTab('publish'); return }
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
      setWizard(false)
      setTab('overview')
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

  const business = { name: brand.name, city: brand.city, state: brand.state }
  const catalogue = previewCatalogue({ ...published, products, ...previewQuery, vendorApproved: approved })
  const websiteProductCount = previewCatalogue({ ...published, products, vendorApproved: approved }).total
  const readiness = websiteReadiness({ website, form, dirty, websiteProductCount, storeApproved: approved })
  const siteUrl = publicSiteUrl(website?.slug || form.slug || 'your-name')
  const subUrl = website?.slug ? subdomainUrl(website.slug) : ''
  const canPublish = !!website && !dirty && problems.length === 0 && !slugError
  const publishBlock = !website ? 'Save your website first.' : dirty ? 'Save your changes before publishing.' : problems[0] || slugError || null
  const templateLabel = (key) => templates.find((t) => t.key === key)?.label || key

  const preview = (
    <SitePreview template={form.template} content={content} business={business} catalogue={catalogue} commerceEnabled={approved}
      note={`Preview of your ${dirty ? 'unsaved ' : ''}draft.`}
      onSearch={(search) => setPreviewQuery((q) => ({ ...q, search }))} onCategory={(category) => setPreviewQuery((q) => ({ ...q, category }))} />
  )
  const productsPanel = (
    <WebsiteProductsPanel content={content} setContent={setContent} approved={approved} catalogueTotal={websiteProductCount}
      rows={listingRows.rows} rowsLoading={listingRows.status === 'loading' || listingRows.status === 'idle'} rowsError={listingRows.error} onRetry={loadListings} />
  )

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
            {wizard && <GhostBtn type='button' onClick={() => { setWizard(false); setTab('design') }}>Open the full editor</GhostBtn>}
            <TealBtn type='button' onClick={save} disabled={busy === 'save' || (!dirty && !!website)}>{busy === 'save' ? 'Saving…' : website ? 'Save changes' : 'Create website'}</TealBtn>
          </div>
        </div>
        {actionError && (
          <div role='alert' style={{ marginTop: 12, padding: 12, borderRadius: 10, background: theme.dangerBg, color: danger, fontSize: 13 }}>
            {actionError}
            {conflict && <> <GhostBtn type='button' onClick={load}>Reload the latest version</GhostBtn> <span style={{ color: gray600 }}>(your unsaved edits will be lost)</span></>}
          </div>
        )}
        {!wizard && (
          <div role='tablist' aria-label='Website builder' style={{ display: 'flex', gap: 4, marginTop: 14, overflowX: 'auto', borderBottom: `1px solid ${border}` }}>
            {TABS.map(([k, label]) => (
              <button key={k} role='tab' id={`tab-${k}`} aria-selected={tab === k} aria-controls={`panel-${k}`} type='button' onClick={() => { setTab(k); setFocusSection('') }}
                style={{ flex: 'none', padding: '10px 14px', border: 0, background: 'none', cursor: 'pointer', fontWeight: tab === k ? 700 : 500, color: tab === k ? tealDeep : gray600, borderBottom: `2px solid ${tab === k ? tealDeep : 'transparent'}` }}>
                {label}
              </button>
            ))}
          </div>
        )}
      </Card>

      {wizard ? (
        <SetupWizard step={step} onStep={setStep} form={form} content={content} templates={templates} businessType={brand.business_type}
          setContent={setContent} onChooseTemplate={chooseTemplate} onPreviewTemplate={setTemplateDialog} upload={upload} readiness={readiness}
          sections={sections} productsPanel={productsPanel} preview={preview} slugError={slugError} onSlugChange={onSlugChange}
          website={website} dirty={dirty} busy={busy} onSave={save} onPublish={publish} />
      ) : (
        <div role='tabpanel' id={`panel-${tab}`} aria-labelledby={`tab-${tab}`}>
          {tab === 'overview' && (
            <WebsiteOverview website={website} status={status} readiness={readiness} websiteProductCount={websiteProductCount} newEnquiries={website ? newEnquiries : 0}
              siteUrl={siteUrl} subUrl={subUrl} onGoTo={goTo} onSave={save} busy={busy} showToast={showToast} />
          )}
          {tab === 'design' && (
            <DesignContentPanel form={form} content={content} templates={templates} businessType={brand.business_type} setContent={setContent}
              onChooseTemplate={chooseTemplate} onPreviewTemplate={setTemplateDialog} upload={upload} focusSection={focusSection} />
          )}
          {tab === 'products' && <Card>{productsPanel}</Card>}
          {tab === 'preview' && <Card>{preview}</Card>}
          {tab === 'enquiries' && <Card>{website ? <EnquiriesInbox repo={repo} businessId={businessId} showToast={showToast} /> : <Empty title='No website yet' description='Create and publish your website to receive enquiries.' />}</Card>}
          {tab === 'publish' && (
            <PublishingPanel form={form} website={website} status={status} slugError={slugError} problems={problems} canPublish={canPublish} publishBlock={publishBlock}
              busy={busy} domain={domain} setDomain={setDomain} history={history} siteUrl={siteUrl} subUrl={subUrl} onSlugChange={onSlugChange}
              onPublish={publish} onUnpublish={() => setConfirmUnpublish(true)} onSaveDomain={saveDomain} showToast={showToast} />
          )}
        </div>
      )}

      <ApplyTemplateDialog show={!!templateDialog} templateKey={templateDialog} templateLabel={templateLabel(templateDialog)} currentTemplate={form.template}
        content={content} business={business} catalogue={catalogue} commerceEnabled={approved} onApply={applyTemplate} onClose={() => setTemplateDialog('')} />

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
