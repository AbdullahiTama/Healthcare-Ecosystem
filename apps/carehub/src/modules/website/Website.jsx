// Business website builder (Part B). A business with no website is guided through five steps (design, business
// information, products and services, preview, publish); a business with one gets a management view: Overview,
// Templates, Design and content, Products, Preview, Enquiries, Domain and publishing. A link with ?tab= opens that tab
// (an old ?tab=content opens Design and content). The public site is served by CareFind at /site/<address> (and a
// subdomain or verified custom domain where configured) from the published snapshot only.
//
// Security: every write is a SECURITY DEFINER RPC that checks website_can_manage (Owner or canManageWebsite) on the
// server; the route guard and the hidden buttons are conveniences. Publishing takes the revision being previewed,
// so a teammate's later save can never be published unseen. Products come from the central catalogue by their
// publication settings (Commerce, Products), never from a second product list.
//
// Templates (shared-website designs.js) are applied through the same save_website_draft call as the Save button: the
// server checks the permission, the business, the template key and the revision. Applying never touches the web
// address, domain, publishing status, search description, contact details, hours, enquiry settings or the business's
// own text; the draft as it was just before is kept on this device so it can be restored.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { Globe, LayoutTemplate, RotateCcw } from 'lucide-react'
import {
  TEMPLATE_SECTIONS, applyDesign, categoryLabel, getDesign, normalizeContent, pagesProblems, publishProblems, starterContent, suggestTemplate,
} from '@care-ecosystem/shared-website'
import { theme } from '../../styles/theme'
import {
  Button, Card, ConfirmDialog, Empty, ErrorState, GhostBtn, Loading, Pill, SectionHead, Sel, TabPanel, Tabs, TealBtn,
} from '../../components/ui'
import { createWebsiteRepository } from './repositories/websiteRepository'
import { createEcommerceRepository, mergeInventoryStatus } from '../ecommerce/repositories'
import {
  domainProblem, forgetPreviousDesign, previewCatalogue, previousDesign, publicSiteUrl, rememberPreviousDesign, slugFromName, slugProblem,
  subdomainUrl, websiteErrorMessage, websiteStatus,
} from './services/websiteService'
import { websiteReadiness } from './services/readiness'
import EnquiriesInbox from './components/EnquiriesInbox'
import TemplateGallery from './components/TemplateGallery'
import SitePreview from './components/SitePreview'
import DesignContentPanel from './components/DesignContentPanel'
import PublishingPanel from './components/PublishingPanel'
import PagesPanel from './components/PagesPanel'
import SetupWizard from './components/SetupWizard'
import WebsiteOverview from './components/WebsiteOverview'
import WebsiteProductsPanel from './components/WebsiteProductsPanel'
import { FORM_PANEL, PANEL } from './components/panelStyles'

const { gray600, gray500, danger } = theme

const TABS = [['overview', 'Overview'], ['templates', 'Templates'], ['design', 'Design and content'], ['pages', 'Pages'], ['products', 'Products'], ['preview', 'Preview'], ['enquiries', 'Enquiries'], ['publish', 'Domain and publishing']]
// links written before Design and Content were one tab
const LEGACY_TABS = { content: 'design' }

export default function Website({ brand, role, perms, products = [], showToast }) {
  const canManage = role === 'Owner' || !!perms?.canManageWebsite
  const repo = useMemo(() => createWebsiteRepository(), [])
  const ecommerce = useMemo(() => createEcommerceRepository(), [])
  const [params, setParams] = useSearchParams()
  const asked = LEGACY_TABS[params.get('tab')] || params.get('tab')
  const requestedTab = TABS.some(([k]) => k === asked) ? asked : null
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
  const [previewPath, setPreviewPath] = useState('/')
  const [previous, setPrevious] = useState(null)
  const [confirmRestore, setConfirmRestore] = useState(false)
  // The draft revision this page last loaded or saved. A ref, because Undo runs from a toast created before the
  // apply's own save finished: it must send the newest revision, not the one its render saw.
  const revision = useRef(null)
  const [confirmUnpublish, setConfirmUnpublish] = useState(false)
  const [unpublishReason, setUnpublishReason] = useState('')
  const [domain, setDomain] = useState('')
  // The guided setup: on for a business that had no website when the page opened (unless a link asked for a tab),
  // until it publishes or opens the full editor. Decided once, on the first successful load.
  const [wizard, setWizard] = useState(false)
  const [step, setStep] = useState('design')
  const openedWithTab = useRef(!!requestedTab)
  const setupDecided = useRef(false)
  const [focusSection, setFocusSection] = useState('')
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
        if (!setupDecided.current) setWizard(!openedWithTab.current)
      }
      setupDecided.current = true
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

  // A new website starts in the guided setup (or, once out of it, the gallery); an existing one on its overview.
  const tab = requestedTab || (website ? 'overview' : 'templates')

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
  const replaceContent = (next) => { setForm((f) => ({ ...f, content: next })); setDirty(true) }
  const upload = (kind) => (file) => repo.uploadAsset(businessId, file, kind)
  const onSlugChange = (v) => update({ slug: v.toLowerCase().replace(/\s+/g, '-') })
  const openTab = (k) => { setTab(k); setFocusSection('') }
  // A readiness "Fix" link, or a figure on the overview: its tab, opened at the section it names.
  const goTo = (target, field) => {
    if (TABS.some(([k]) => k === target)) setTab(target)
    setFocusSection(field || '')
  }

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
    if (slugError) { setActionError(slugError); if (wizard) setStep('publish'); else setTab('publish'); return }
    // A page without a title would be dropped when the content is cleaned, so it is refused rather than lost.
    const pageProblem = content.pages?.some((p) => !String(p.title || '').trim()) ? 'Every page needs a title.' : pagesProblems(content.pages)[0]
    if (pageProblem) { setActionError(pageProblem); if (!wizard) setTab('pages'); return }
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
    if (slugError) throw new Error(`${slugError} Set your web address ${wizard ? 'in the Publish step' : 'under Domain and publishing'} first.`)
    const before = { template: form.template, content: normalizeContent(content, form.template), label: currentDesignLabel }
    const designSections = TEMPLATE_SECTIONS[design.layout] || TEMPLATE_SECTIONS.general
    const next = applyDesign({ template: form.template, content, design, useColors, addSamples, sections: designSections })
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

  const catalogue = previewCatalogue({ ...published, products, ...previewQuery, vendorApproved: approved })
  const allPreviewRows = previewCatalogue({ ...published, products, vendorApproved: approved })
  const websiteProductCount = allPreviewRows.total
  const readiness = websiteReadiness({ website, form, dirty, websiteProductCount, storeApproved: approved })
  const siteUrl = publicSiteUrl(website?.slug || form.slug || 'your-name')
  const subUrl = website?.slug ? subdomainUrl(website.slug) : ''
  const appliedDesign = getDesign(content.design?.preset)
  const layoutLabel = templates.find((t) => t.key === form.template)?.label || form.template
  const currentDesignLabel = appliedDesign ? appliedDesign.name : `${layoutLabel} (original look)`
  const previewBusiness = { name: brand.name, city: brand.city, state: brand.state }
  const previewCtx = { commerceEnabled: approved, onSearch: (search) => setPreviewQuery((q) => ({ ...q, search })), onCategory: (category) => setPreviewQuery((q) => ({ ...q, category })) }
  const canPublish = !!website && !dirty && problems.length === 0 && !slugError
  const publishBlock = !website ? 'Save your website first.' : dirty ? 'Save your changes before publishing.' : problems[0] || slugError || null

  // Shown both in the Templates tab and in the first step of the guided setup.
  const templatesView = (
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
  )
  // Shown in the Preview tab and in the guided setup's Preview step.
  const previewView = (
    <Card style={PANEL}>
      <p style={{ margin: `0 0 ${theme.space[6]}px`, fontSize: theme.type.body.size, color: gray600 }}>Preview of your {dirty ? 'unsaved ' : ''}draft. Ordering and enquiries are turned off here.</p>
      <SitePreview title='Website preview' template={form.template} content={content} business={previewBusiness} catalogue={catalogue} rows={allPreviewRows.items} ctx={previewCtx}
        device={device} onDeviceChange={setDevice} path={previewPath} onPathChange={setPreviewPath} />
    </Card>
  )
  const productsPanel = (
    <WebsiteProductsPanel content={content} setContent={setContent} approved={approved} catalogueTotal={websiteProductCount}
      rows={listingRows.rows} rowsLoading={listingRows.status === 'loading' || listingRows.status === 'idle'} rowsError={listingRows.error} onRetry={loadListings} />
  )

  return (
    <div>
      {intro(
        <>
          <Pill label={status.label} type={status.tone} />
          {dirty && <span role='status' style={{ fontSize: theme.type.bodySm.size, fontWeight: 600, color: theme.amberText }}>Unsaved changes</span>}
          {wizard && <GhostBtn type='button' onClick={() => { setWizard(false); openTab('design') }}>Open the full editor</GhostBtn>}
          <TealBtn type='button' onClick={save} disabled={busy === 'save' || (!dirty && !!website)}>{busy === 'save' ? 'Saving…' : website ? 'Save changes' : 'Create website'}</TealBtn>
        </>,
      )}
      {actionError && (
        <div role='alert' style={{ marginBottom: theme.layout.stackGap, padding: theme.space[6], borderRadius: theme.radius.md, background: theme.dangerBg, color: danger, fontSize: theme.type.body.size }}>
          {actionError}
          {conflict && <> <GhostBtn type='button' onClick={load}>Reload the latest version</GhostBtn> <span style={{ color: gray600 }}>(your unsaved edits will be lost)</span></>}
        </div>
      )}

      {wizard ? (
        <SetupWizard step={step} onStep={setStep} form={form} content={content} setContent={setContent} upload={upload} readiness={readiness}
          sections={sections} templatesView={templatesView} productsPanel={productsPanel} preview={previewView} slugError={slugError}
          onSlugChange={onSlugChange} website={website} dirty={dirty} busy={busy} onSave={save} onPublish={publish} />
      ) : (
        <>
          <Tabs label='Website builder' idPrefix='website' tabs={TABS.map(([key, label]) => ({ key, label }))} value={tab} onChange={openTab} />
          <TabPanel id={tab} idPrefix='website'>
            {tab === 'overview' && (
              <WebsiteOverview website={website} status={status} readiness={readiness} websiteProductCount={websiteProductCount} newEnquiries={website ? newEnquiries : 0}
                siteUrl={siteUrl} subUrl={subUrl} onGoTo={goTo} onSave={save} busy={busy} showToast={showToast} />
            )}
            {tab === 'templates' && templatesView}
            {tab === 'design' && (
              <DesignContentPanel form={form} content={content} setContent={setContent} upload={upload} focusSection={focusSection}
                designLabel={currentDesignLabel} onBrowseTemplates={() => openTab('templates')} />
            )}
            {tab === 'pages' && (
              <PagesPanel content={content} onContent={replaceContent} categories={allPreviewRows.categories} upload={upload('page')}
                onPreview={(path) => { setPreviewPath(path); openTab('preview') }} />
            )}
            {tab === 'products' && <Card style={FORM_PANEL}>{productsPanel}</Card>}
            {tab === 'preview' && previewView}
            {tab === 'enquiries' && <Card style={PANEL}>{website ? <EnquiriesInbox repo={repo} businessId={businessId} showToast={showToast} /> : <Empty title='No website yet' description='Create and publish your website to receive enquiries.' />}</Card>}
            {tab === 'publish' && (
              <PublishingPanel form={form} website={website} status={status} slugError={slugError} problems={problems} canPublish={canPublish} publishBlock={publishBlock}
                busy={busy} domain={domain} setDomain={setDomain} history={history} siteUrl={siteUrl} subUrl={subUrl} onSlugChange={onSlugChange}
                onPublish={publish} onUnpublish={() => setConfirmUnpublish(true)} onSaveDomain={saveDomain} showToast={showToast} />
            )}
          </TabPanel>
        </>
      )}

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
