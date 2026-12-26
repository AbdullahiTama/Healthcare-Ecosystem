// The Pages tab: the website's pages, their order in the menu, each page's address, search text and status, and the
// sections on each page. Presentation and editing of the draft only: the page owns the content, Save stores it through
// save_website_draft (which re-checks the whole structure in the database: carehub_20270413), and nothing reaches the
// public site until it is published.
//
// Every control is a native button, input or select with a visible or accessible name; reordering uses Move up / Move
// down buttons (no drag and drop), so it works from a keyboard and a screen reader.
import { useEffect, useMemo, useState } from 'react'
import { ArrowDown, ArrowUp, Copy, Eye, EyeOff, FilePlus2, Home, Pencil, Plus, Trash2 } from 'lucide-react'
import {
  PAGE_LIMITS, PAGE_SLUG_PATTERN, RESERVED_PAGE_SLUGS, SECTION_TYPES, SECTION_TYPE_KEYS, SUGGESTED_PAGES, customPage, deletePage,
  duplicateSection, moveItem, newSection, normalizeNavigation, pagePath, pageSlugFrom, pagesProblems, renamePageSlug, safeLink, setHomePage, startPages,
} from '@care-ecosystem/shared-website'
import { theme } from '../../../styles/theme'
import { Card, ConfirmDialog, Empty, GhostBtn, Inp, Pill, Sel, Textarea, Toggle, TealBtn } from '../../../components/ui'
import { FieldGroup, ImageField } from './EditorFields'
import { FORM_PANEL } from './panelStyles'

const { gray600, gray500, border, danger, tealDeep, tealMist, textDark } = theme

// Why an address cannot be used, or ''.
export function pageSlugProblem(slug, pages, id) {
  if (!PAGE_SLUG_PATTERN.test(slug)) return 'Use lowercase letters, numbers and hyphens (up to 48), starting and ending with a letter or number.'
  if (RESERVED_PAGE_SLUGS.includes(slug)) return `/${slug} is used by the website itself (shop, cart, checkout…). Choose another address.`
  const clash = pages.find((p) => p.slug === slug && p.id !== id)
  if (clash) return `“${clash.title}” already uses /${slug}.`
  return ''
}

// A typed link that the site would drop: tell the person now rather than losing it silently on save.
const linkProblem = (v) => (v && !safeLink(v) ? 'Use a page on your site (/about), an https:// link, tel: or mailto:.' : '')

function SectionField({ field, value, onChange, categories, upload, idBase }) {
  const id = `${idBase}-${field.key}`
  if (field.kind === 'textarea') {
    return <Textarea id={id} label={field.label} value={value || ''} onChange={onChange} rows={field.rows || 3} maxLength={field.max} helperText={field.max ? `${(value || '').length}/${field.max}` : undefined} />
  }
  if (field.kind === 'image') return <ImageField label={field.label} value={value || ''} onChange={onChange} onUpload={upload} />
  if (field.kind === 'link') {
    const problem = linkProblem(value)
    return <Inp id={id} label={field.label} value={value || ''} onChange={onChange} placeholder='/shop, /contact or https://' error={problem} helperText={problem || 'A page on your site (for example /shop or /contact), an https:// link, tel: or mailto:.'} />
  }
  if (field.kind === 'select') {
    // The first option is the default; the Select's own empty option stands for it.
    const first = field.options[0][0]
    return <Sel id={id} label={field.label} value={value && String(value) !== first ? String(value) : ''} onChange={(v) => onChange(v || first)} placeholder={field.options[0][1]} options={field.options.slice(1).map(([v, l]) => ({ value: v, label: l }))} />
  }
  if (field.kind === 'category') {
    return <Sel id={id} label={field.label} value={value || ''} onChange={onChange} placeholder='All categories' options={categories.map((c) => ({ value: c, label: c }))} helperText={categories.length ? undefined : 'Your website has no product categories yet.'} />
  }
  if (field.kind === 'number') {
    return <Inp id={id} type='number' label={field.label} value={value ?? ''} min={field.min} max={field.max} onChange={(v) => onChange(v === '' ? '' : Number(v))} />
  }
  if (field.kind === 'list') return <ListField field={field} value={value || []} onChange={onChange} categories={categories} upload={upload} idBase={id} />
  return <Inp id={id} label={field.label} value={value || ''} onChange={onChange} maxLength={field.max} />
}

function ListField({ field, value, onChange, categories, upload, idBase }) {
  const blank = Object.fromEntries(field.fields.map((f) => [f.key, '']))
  const set = (i, key, v) => onChange(value.map((x, j) => (j === i ? { ...x, [key]: v } : x)))
  return (
    <div>
      <p style={{ margin: '0 0 8px', fontSize: 12, fontWeight: 700 }}>{field.label} <span style={{ fontWeight: 400, color: gray500 }}>({value.length}/{PAGE_LIMITS.items})</span></p>
      {value.length === 0 && <p style={{ margin: '0 0 8px', fontSize: 12, color: gray500 }}>No {field.itemLabel}s yet.</p>}
      <ol style={{ listStyle: 'none', padding: 0, margin: 0, display: 'grid', gap: 10 }}>
        {value.map((item, i) => (
          <li key={i} style={{ border: `1px solid ${border}`, borderRadius: 10, padding: 12, display: 'grid', gap: 8 }}>
            {field.fields.map((f) => (
              <SectionField key={f.key} field={{ ...f, label: `${f.label} ${i + 1}` }} value={item[f.key]} onChange={(v) => set(i, f.key, v)} categories={categories} upload={upload} idBase={`${idBase}-${i}`} />
            ))}
            <div style={{ display: 'flex', gap: 6, justifyContent: 'flex-end' }}>
              <GhostBtn type='button' aria-label={`Move ${field.itemLabel} ${i + 1} up`} onClick={() => onChange(moveItem(value, i, -1))} disabled={i === 0}><ArrowUp size={14} aria-hidden='true' /></GhostBtn>
              <GhostBtn type='button' aria-label={`Move ${field.itemLabel} ${i + 1} down`} onClick={() => onChange(moveItem(value, i, 1))} disabled={i === value.length - 1}><ArrowDown size={14} aria-hidden='true' /></GhostBtn>
              <GhostBtn type='button' aria-label={`Remove ${field.itemLabel} ${i + 1}`} onClick={() => onChange(value.filter((_, j) => j !== i))}><Trash2 size={14} aria-hidden='true' /></GhostBtn>
            </div>
          </li>
        ))}
      </ol>
      {value.length < PAGE_LIMITS.items && <GhostBtn type='button' onClick={() => onChange([...value, blank])} style={{ marginTop: 8 }}><Plus size={14} aria-hidden='true' /> Add {field.itemLabel}</GhostBtn>}
    </div>
  )
}

// A short line describing what a section shows, for the collapsed list.
function sectionSummary(section) {
  const p = section.props || {}
  return p.heading || p.text || (section.type === 'template_home' ? 'Banner, services, shop, reviews and contact from Design and content' : '')
}

function SectionsEditor({ page, onChange, categories, upload }) {
  const [open, setOpen] = useState(null)
  const [adding, setAdding] = useState('')
  const sections = page.sections
  const setSections = (next) => onChange({ ...page, sections: next })
  const setProp = (i, key, v) => setSections(sections.map((s, j) => (j === i ? { ...s, props: { ...s.props, [key]: v } } : s)))
  const groups = useMemo(() => {
    const out = {}
    for (const key of SECTION_TYPE_KEYS) (out[SECTION_TYPES[key].group] ||= []).push(key)
    return out
  }, [])
  const add = () => {
    if (!adding) return
    setSections([...sections, newSection(adding, { heading: SECTION_TYPES[adding].label })])
    setOpen(sections.length)
    setAdding('')
  }
  const full = sections.length >= PAGE_LIMITS.sections
  return (
    <FieldGroup title={`Sections (${sections.length}/${PAGE_LIMITS.sections})`} description='Shown from top to bottom. Hidden sections stay in your draft but are never shown to visitors.'>
      {sections.length === 0 && <p style={{ margin: 0, fontSize: 13, color: gray500 }}>This page has no sections yet. Add one below.</p>}
      <ol style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: 8 }}>
        {sections.map((s, i) => {
          const def = SECTION_TYPES[s.type]
          if (!def) return null
          const label = `${def.label}${sectionSummary(s) ? `: ${sectionSummary(s)}` : ''}`
          const isOpen = open === i
          return (
            <li key={s.id} style={{ border: `1px solid ${isOpen ? tealDeep : border}`, borderRadius: 10, background: s.hidden ? theme.gray50 : 'white' }}>
              <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, padding: '8px 10px' }}>
                <div style={{ flex: '1 1 180px', minWidth: 0 }}>
                  <p style={{ margin: 0, fontWeight: 700, fontSize: 13, color: s.hidden ? gray500 : textDark }}>{i + 1}. {def.label} {s.hidden && <Pill label='Hidden' type='gray' />}</p>
                  {sectionSummary(s) && <p style={{ margin: '2px 0 0', fontSize: 12, color: gray600, overflowWrap: 'anywhere' }}>{sectionSummary(s)}</p>}
                </div>
                <div role='group' aria-label={`Actions for section ${i + 1}, ${label}`} style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                  {def.fields.length > 0 && <GhostBtn type='button' aria-expanded={isOpen} aria-label={`${isOpen ? 'Close' : 'Edit'} section ${i + 1}`} onClick={() => setOpen(isOpen ? null : i)}><Pencil size={14} aria-hidden='true' /> {isOpen ? 'Done' : 'Edit'}</GhostBtn>}
                  <GhostBtn type='button' aria-label={`Move section ${i + 1} up`} onClick={() => { setSections(moveItem(sections, i, -1)); setOpen(null) }} disabled={i === 0}><ArrowUp size={14} aria-hidden='true' /></GhostBtn>
                  <GhostBtn type='button' aria-label={`Move section ${i + 1} down`} onClick={() => { setSections(moveItem(sections, i, 1)); setOpen(null) }} disabled={i === sections.length - 1}><ArrowDown size={14} aria-hidden='true' /></GhostBtn>
                  <GhostBtn type='button' aria-label={`Duplicate section ${i + 1}`} onClick={() => setSections(duplicateSection(sections, i))} disabled={full}><Copy size={14} aria-hidden='true' /></GhostBtn>
                  <GhostBtn type='button' aria-pressed={s.hidden} aria-label={`${s.hidden ? 'Show' : 'Hide'} section ${i + 1}`} onClick={() => setSections(sections.map((x, j) => (j === i ? { ...x, hidden: !x.hidden } : x)))}>
                    {s.hidden ? <Eye size={14} aria-hidden='true' /> : <EyeOff size={14} aria-hidden='true' />}
                  </GhostBtn>
                  <GhostBtn type='button' aria-label={`Remove section ${i + 1}`} onClick={() => { setSections(sections.filter((_, j) => j !== i)); setOpen(null) }}><Trash2 size={14} aria-hidden='true' /></GhostBtn>
                </div>
              </div>
              {isOpen && (
                <div style={{ borderTop: `1px solid ${border}`, padding: 12, display: 'grid', gap: 12 }}>
                  <p style={{ margin: 0, fontSize: 12, color: gray600 }}>{def.description}</p>
                  {def.fields.map((f) => <SectionField key={f.key} field={f} value={s.props?.[f.key]} onChange={(v) => setProp(i, f.key, v)} categories={categories} upload={upload} idBase={`sec-${s.id}`} />)}
                </div>
              )}
            </li>
          )
        })}
      </ol>
      <div style={{ display: 'flex', gap: 8, alignItems: 'flex-end', flexWrap: 'wrap' }}>
        <div style={{ flex: '1 1 220px' }}>
          <label htmlFor='add-section' style={{ display: 'block', fontSize: 12, fontWeight: 600, marginBottom: 4 }}>Add a section</label>
          <select id='add-section' value={adding} onChange={(e) => setAdding(e.target.value)} disabled={full}
            style={{ width: '100%', minHeight: 40, borderRadius: 8, border: `1px solid ${border}`, padding: '0 10px', fontFamily: theme.fontFamily }}>
            <option value=''>Choose a section type…</option>
            {Object.entries(groups).map(([group, keys]) => (
              <optgroup key={group} label={group}>{keys.map((k) => <option key={k} value={k}>{SECTION_TYPES[k].label}</option>)}</optgroup>
            ))}
          </select>
        </div>
        <TealBtn type='button' onClick={add} disabled={!adding || full}><Plus size={15} aria-hidden='true' /> Add section</TealBtn>
      </div>
      {adding && <p style={{ margin: 0, fontSize: 12, color: gray600 }}>{SECTION_TYPES[adding].description}</p>}
      {full && <p style={{ margin: 0, fontSize: 12, color: gray600 }}>A page can have {PAGE_LIMITS.sections} sections. Remove one to add another.</p>}
    </FieldGroup>
  )
}

function PageSettings({ page, pages, content, onContent, onPage, onPreview }) {
  const [slug, setSlug] = useState(page.slug)
  useEffect(() => setSlug(page.slug), [page.id, page.slug])
  const slugError = slug === page.slug ? '' : pageSlugProblem(slug, pages, page.id)
  const applySlug = () => {
    if (slug === page.slug || slugError) return
    onContent(renamePageSlug(content, page.id, slug))
  }
  return (
    <FieldGroup title='Page settings'>
      <Inp id={`page-title-${page.id}`} label='Page title (shown in the menu)' value={page.title} maxLength={PAGE_LIMITS.title} onChange={(v) => onPage({ ...page, title: v })} error={page.title.trim() ? '' : 'A page needs a title.'} />
      {page.isHome
        ? <p style={{ margin: 0, fontSize: 13, color: gray600 }}>This is your home page. Visitors see it at your website’s main address.</p>
        : (
          <div>
            <div style={{ display: 'flex', gap: 8, alignItems: 'flex-end', flexWrap: 'wrap' }}>
              <div style={{ flex: '1 1 220px' }}>
                <Inp id={`page-slug-${page.id}`} label='Page address' value={slug} onChange={(v) => setSlug(v.toLowerCase().replace(/\s+/g, '-'))} onBlur={applySlug} error={slugError}
                  helperText={slugError || `Shown as /${slug || '…'}${page.status === 'published' && slug !== page.slug ? `. Old links to /${page.slug} will open the new address.` : ''}`} />
              </div>
              {slug !== page.slug && <GhostBtn type='button' onClick={applySlug} disabled={!!slugError}>Use this address</GhostBtn>}
            </div>
          </div>
        )}
      <Sel id={`page-status-${page.id}`} label='Status' value={page.status === 'draft' ? 'draft' : ''} placeholder='Live when the website is published' options={[{ value: 'draft', label: 'Draft (only you can see it in the preview)' }]}
        onChange={(v) => onPage({ ...page, status: v === 'draft' ? 'draft' : 'published' })}
        helperText={page.isHome ? 'The home page is always live.' : undefined} disabled={page.isHome} />
      <Toggle label='Show in the header menu' value={page.showInNav} onChange={(v) => onPage({ ...page, showInNav: v })} />
      <Toggle label='Show in the footer' value={page.showInFooter} onChange={(v) => onPage({ ...page, showInFooter: v })} />
      <Inp id={`page-seo-title-${page.id}`} label='Search title (optional)' value={page.seo.title} maxLength={PAGE_LIMITS.seoTitle}
        onChange={(v) => onPage({ ...page, seo: { ...page.seo, title: v } })} helperText={`${page.seo.title.length}/${PAGE_LIMITS.seoTitle}. Shown in search results and browser tabs. Leave empty to use the page title and your business name.`} />
      <Textarea id={`page-seo-desc-${page.id}`} label='Search description (optional)' value={page.seo.description} maxLength={PAGE_LIMITS.seoDescription} rows={2}
        onChange={(v) => onPage({ ...page, seo: { ...page.seo, description: v } })} helperText={`${page.seo.description.length}/${PAGE_LIMITS.seoDescription}. Leave empty to use your website’s description.`} />
      <div><GhostBtn type='button' onClick={() => onPreview(pagePath(page))}><Eye size={14} aria-hidden='true' /> Preview this page</GhostBtn></div>
    </FieldGroup>
  )
}

export default function PagesPanel({ content, onContent, categories = [], upload, onPreview }) {
  const pages = content.pages
  const [selectedId, setSelectedId] = useState(pages?.[0]?.id || null)
  const [confirmDelete, setConfirmDelete] = useState(null)
  const [newTitle, setNewTitle] = useState('')
  const [error, setError] = useState('')
  const selected = pages?.find((p) => p.id === selectedId) || pages?.[0] || null
  const nav = normalizeNavigation(content.navigation)
  const problems = pages ? pagesProblems(pages) : []

  if (!pages) {
    return (
      <Card style={FORM_PANEL}>
        <Empty icon={<FilePlus2 size={36} color={gray500} aria-hidden='true' />} title='Your website is one page'
          description='Add pages such as About us, Contact, FAQ and your delivery policy. Your current home page, products and design are kept, and nothing changes on your public site until you publish.' />
        <div style={{ display: 'flex', justifyContent: 'center' }}>
          <TealBtn type='button' onClick={() => { const next = startPages(); onContent({ ...content, pages: next }); setSelectedId(next[0].id) }}>Set up pages</TealBtn>
        </div>
      </Card>
    )
  }

  const setPages = (next) => onContent({ ...content, pages: next })
  const updatePage = (page) => setPages(pages.map((p) => (p.id === page.id ? page : p)))
  const addPage = (page) => {
    if (pages.length >= PAGE_LIMITS.pages) { setError(`A website can have at most ${PAGE_LIMITS.pages} pages.`); return }
    setError('')
    setPages([...pages, page])
    setSelectedId(page.id)
  }
  const missing = SUGGESTED_PAGES.filter((s) => !pages.some((p) => p.slug === s.make().slug))
  const remove = (page) => {
    const r = deletePage(pages, page.id)
    if (r.error) { setError(r.error); return }
    // links that pointed at the deleted page's address stop redirecting there
    onContent({ ...content, pages: r.pages, redirects: (content.redirects || []).filter((x) => x.to !== page.slug) })
    setSelectedId(r.pages[0]?.id || null)
    setConfirmDelete(null)
  }

  return (
    <div style={{ display: 'grid', gap: theme.layout.stackGap }}>
      {(problems.length > 0 || error) && (
        <div role='alert' style={{ padding: 12, borderRadius: 10, background: theme.dangerBg, color: danger, fontSize: 13 }}>
          {[error, ...problems].filter(Boolean).map((p) => <p key={p} style={{ margin: '2px 0' }}>{p}</p>)}
        </div>
      )}
      <div style={{ display: 'grid', gap: theme.layout.stackGap, gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 300px), 1fr))', alignItems: 'start' }}>
        <Card style={{ ...FORM_PANEL, display: 'grid', gap: 12 }}>
          <h3 style={{ margin: 0, fontSize: 15, color: textDark }}>Pages ({pages.length}/{PAGE_LIMITS.pages})</h3>
          <p style={{ margin: 0, fontSize: 12, color: gray600 }}>The order here is the order of your header menu.</p>
          <ol aria-label='Website pages' style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: 6 }}>
            {pages.map((p, i) => {
              const on = selected?.id === p.id
              return (
                <li key={p.id} style={{ display: 'flex', alignItems: 'center', gap: 4, border: `1px solid ${on ? tealDeep : border}`, background: on ? tealMist : 'white', borderRadius: 10, padding: 4 }}>
                  <button type='button' aria-current={on ? 'true' : undefined} onClick={() => setSelectedId(p.id)}
                    style={{ flex: 1, minWidth: 0, minHeight: 44, textAlign: 'left', background: 'transparent', border: 'none', cursor: 'pointer', padding: '4px 8px', fontFamily: theme.fontFamily }}>
                    <span style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 700, fontSize: 13, color: textDark }}>
                      {p.isHome && <Home size={14} aria-label='Home page' />}<span style={{ overflowWrap: 'anywhere' }}>{p.title}</span>
                    </span>
                    <span style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 2, fontSize: 11, color: gray600 }}>
                      <span>{pagePath(p)}</span>
                      {p.status === 'draft' && <Pill label='Draft' type='amber' />}
                      {!p.showInNav && <Pill label='Not in menu' type='gray' />}
                    </span>
                  </button>
                  <GhostBtn type='button' aria-label={`Move ${p.title} up`} onClick={() => setPages(moveItem(pages, i, -1))} disabled={i === 0}><ArrowUp size={14} aria-hidden='true' /></GhostBtn>
                  <GhostBtn type='button' aria-label={`Move ${p.title} down`} onClick={() => setPages(moveItem(pages, i, 1))} disabled={i === pages.length - 1}><ArrowDown size={14} aria-hidden='true' /></GhostBtn>
                </li>
              )
            })}
          </ol>

          <FieldGroup title='Add a page'>
            {missing.length > 0 && (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                {missing.map((s) => (
                  <GhostBtn key={s.key} type='button' onClick={() => addPage(s.make())}><Plus size={14} aria-hidden='true' /> {s.title}</GhostBtn>
                ))}
              </div>
            )}
            <div style={{ display: 'flex', gap: 8, alignItems: 'flex-end', flexWrap: 'wrap' }}>
              <div style={{ flex: '1 1 160px' }}><Inp id='new-page-title' label='Or a page of your own' value={newTitle} onChange={setNewTitle} placeholder='Our services' maxLength={PAGE_LIMITS.title} /></div>
              <GhostBtn type='button' disabled={!newTitle.trim() || !pageSlugFrom(newTitle)} onClick={() => { addPage(customPage(newTitle.trim(), pages)); setNewTitle('') }}>Add page</GhostBtn>
            </div>
          </FieldGroup>

          <FieldGroup title='Shop link'>
            <Toggle label='Show “Shop” in the header menu' value={nav.showShop} onChange={(v) => onContent({ ...content, navigation: { ...nav, showShop: v } })} />
            <Toggle label='Show “Shop” in the footer' value={nav.footerShop} onChange={(v) => onContent({ ...content, navigation: { ...nav, footerShop: v } })} />
            <Inp id='shop-label' label='Shop link text' value={nav.shopLabel} maxLength={30} onChange={(v) => onContent({ ...content, navigation: { ...nav, shopLabel: v } })} />
          </FieldGroup>
        </Card>

        {selected && (
          <Card style={{ ...FORM_PANEL, display: 'grid', gap: 12 }}>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center', justifyContent: 'space-between' }}>
              <h3 style={{ margin: 0, fontSize: 15, color: textDark, overflowWrap: 'anywhere' }}>{selected.title || 'Untitled page'}</h3>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                {!selected.isHome && <GhostBtn type='button' onClick={() => setPages(setHomePage(pages, selected.id))}><Home size={14} aria-hidden='true' /> Make home page</GhostBtn>}
                <GhostBtn type='button' onClick={() => (selected.isHome ? setError('This is your home page. Make another page the home page before deleting it.') : setConfirmDelete(selected))}
                  aria-disabled={selected.isHome || undefined}><Trash2 size={14} aria-hidden='true' /> Delete page</GhostBtn>
              </div>
            </div>
            <PageSettings key={selected.id} page={selected} pages={pages} content={content} onContent={onContent} onPage={updatePage} onPreview={onPreview} />
            <SectionsEditor key={`s-${selected.id}`} page={selected} onChange={updatePage} categories={categories} upload={upload} />
          </Card>
        )}
      </div>

      <ConfirmDialog show={!!confirmDelete} onClose={() => setConfirmDelete(null)} onConfirm={() => remove(confirmDelete)} title={`Delete “${confirmDelete?.title}”?`} confirmLabel='Delete page'
        consequence={<p style={{ margin: 0 }}>The page and its sections are removed from your draft. Your public site keeps it until you publish. Links to /{confirmDelete?.slug} will show “page not found” once you publish.</p>} />
    </div>
  )
}
