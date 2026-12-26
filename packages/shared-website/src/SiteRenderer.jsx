// Renders one page of a multi-page business website inside the site's shared chrome: a header with the business's
// logo, real-route navigation (a menu drawer on small screens), cart and contact action; the page's sections; a footer
// with footer navigation and contact details. Used by the CareFind public site (every page, the shop, product pages,
// cart and checkout as `children`) and by the CareHub preview (mode 'preview': nothing can be ordered or sent).
//
// The industry templates supply their look through the design tokens (WebsiteRenderer's CSS custom properties) and
// their home layout through the template_home section, which renders the template's body without its own header and
// footer (ctx.embedded). Responsive behaviour lives in ONE scoped stylesheet (SITE_CSS) shared by every template, so
// breakpoints, the mobile menu, grids and touch targets behave the same everywhere.
//
// ctx, in addition to WebsiteRenderer's:
//   href(path) → string            a site path ('/about') to a link the browser can follow (adds /site/<slug> etc.)
//   navigate(path)                 optional: in-app navigation for internal links (no full page load)
//   currentPath                    the current site path, for the active navigation item
//   loadProducts({ category, sort, limit }) → Promise<{ items, categories }>   product sections' data
//   onBuyNow(item, qty)            optional: add to cart and go to checkout
//   productHref(item) → string     optional: the product's page
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ChevronRight, Clock, Menu, Phone, ShoppingCart, Siren, X } from 'lucide-react'
import './builtins.js'
import { getTemplate } from './registry.js'
import { formatNaira, normalizeContent, telHref } from './content.js'
import { designVars } from './designs.js'
import { isInternalLink, navigationLinks, SECTION_TYPES } from './pages.js'
import { categorySlug } from './catalogueQuery.js'
import { Address, AddToCart, Availability, ContactActions, EnquiryForm, HoursTable, Logo, OpenBadge, ProductImage, band, btnRadius, font, radius, sectionPad, useBrand, wrap, pageWrap } from './sections.jsx'

// Breakpoints: phones below 640px, tablets 640–899px, laptops and up from 900px. Everything else is fluid (clamp, auto-fill).
export const SITE_CSS = `
.cw-root{overflow-x:clip;min-height:100vh;display:flex;flex-direction:column}
.cw-root *,.cw-root *::before,.cw-root *::after{box-sizing:border-box}
.cw-root img{max-width:100%}
.cw-root h1,.cw-root h2,.cw-root h3,.cw-root p{overflow-wrap:anywhere}
.cw-main{flex:1}
.cw-skip{position:absolute;left:-9999px;top:0;z-index:50;padding:10px 14px;background:#fff;color:#111827}
.cw-skip:focus{left:8px;top:8px}
.cw-header{position:sticky;top:0;z-index:20;border-bottom:1px solid #e5e7eb}
.cw-bar{display:flex;align-items:center;gap:12px;min-height:64px}
.cw-brand{display:flex;align-items:center;gap:10px;min-width:0;min-height:44px;flex:1;color:inherit;text-decoration:none}
.cw-brand-name{font-weight:800;font-size:18px;line-height:1.2;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.cw-nav{display:flex;align-items:center;gap:2px;flex-wrap:nowrap;min-width:0}
.cw-nav a{display:inline-flex;align-items:center;min-height:44px;padding:0 12px;border-radius:8px;color:inherit;text-decoration:none;font-size:15px;font-weight:500;white-space:nowrap}
.cw-nav a[aria-current="page"]{font-weight:700;text-decoration:underline;text-underline-offset:6px;text-decoration-thickness:2px}
.cw-nav a:hover{background:rgba(127,127,127,.12)}
.cw-icon-btn{position:relative;display:inline-grid;place-items:center;min-width:44px;min-height:44px;border-radius:999px;border:1px solid currentColor;background:transparent;color:inherit;cursor:pointer;flex:none}
.cw-menu-btn{display:none}
.cw-collapsed .cw-nav,.cw-collapsed .cw-cta{display:none}
.cw-collapsed .cw-menu-btn{display:inline-grid}
.cw-cta{flex:none;display:inline-flex}
.cw-drawer{position:fixed;inset:0;z-index:40;display:flex;justify-content:flex-end;background:rgba(17,24,39,.45)}
.cw-drawer-panel{width:min(86vw,360px);height:100%;overflow-y:auto;background:#fff;color:#111827;padding:16px;display:flex;flex-direction:column;gap:4px}
.cw-drawer-panel a{display:flex;align-items:center;justify-content:space-between;min-height:48px;padding:0 12px;border-radius:10px;color:inherit;text-decoration:none;font-size:16px;font-weight:500}
.cw-drawer-panel a[aria-current="page"]{background:rgba(127,127,127,.12);font-weight:700}
.cw-grid{display:grid;gap:16px;grid-template-columns:repeat(var(--cw-cols,4),minmax(0,1fr))}
.cw-split{display:grid;gap:clamp(20px,4vw,48px);grid-template-columns:1fr 1fr;align-items:center}
.cw-split.cw-img-left>:first-child{order:2}
.cw-footer-cols{display:grid;gap:24px;grid-template-columns:2fr 1fr 1fr}
.cw-hero{position:relative;display:grid;align-items:center;min-height:clamp(320px,52vh,560px);background-size:cover;background-position:center}
.cw-shop{display:grid;gap:24px;grid-template-columns:260px minmax(0,1fr);align-items:start}
.cw-filters-open{display:none}
.cw-sheet{position:fixed;inset:0;z-index:40;display:flex;align-items:flex-end;background:rgba(17,24,39,.45)}
.cw-sheet-panel{width:100%;max-height:88vh;overflow-y:auto;background:#fff;color:#111827;border-radius:18px 18px 0 0;padding:16px 16px 0}
.cw-sheet-actions{position:sticky;bottom:0;display:flex;gap:10px;padding:12px 0 16px;background:#fff;border-top:1px solid #e5e7eb}
.cw-product{display:grid;gap:clamp(20px,4vw,48px);grid-template-columns:minmax(0,1fr) minmax(0,1fr);align-items:start}
@media (max-width:1099px){.cw-grid{--cw-cols:3 !important}}
@media (max-width:899px){
  .cw-nav,.cw-cta{display:none}
  .cw-menu-btn{display:inline-grid}
  .cw-grid{--cw-cols:2 !important}
  .cw-footer-cols{grid-template-columns:1fr 1fr}
  .cw-shop{grid-template-columns:minmax(0,1fr)}
  .cw-shop-aside{display:none}
  .cw-filters-open{display:inline-flex}
}
@media (max-width:639px){
  .cw-split,.cw-product{grid-template-columns:minmax(0,1fr)}
  .cw-split.cw-img-left>:first-child{order:0}
  .cw-footer-cols{grid-template-columns:1fr}
  .cw-brand-name{font-size:16px}
  .cw-grid.cw-compact{--cw-cols:1 !important}
}
@media (max-width:359px){.cw-grid{--cw-cols:1 !important}}
@media (prefers-reduced-motion:no-preference){.cw-drawer-panel,.cw-sheet-panel{animation:cw-in .18s ease-out}}
@keyframes cw-in{from{transform:translateY(8px);opacity:.6}to{transform:none;opacity:1}}
`

const EMPTY_CATALOGUE = { items: [], categories: [], total: 0 }
const hrefOf = (ctx, path) => (ctx.href ? ctx.href(path) : path)

// A link that stays inside the site without a page load when the host app can navigate.
export function SiteLink({ to, ctx, children, ...rest }) {
  if (!to) return null
  if (!isInternalLink(to)) {
    const external = to.startsWith('https:')
    return <a href={to} {...(external ? { target: '_blank', rel: 'noopener noreferrer' } : {})} {...rest}>{children}</a>
  }
  if (to.startsWith('#')) return <a href={to} {...rest}>{children}</a>
  const onClick = (e) => {
    rest.onClick?.(e)
    if (e.defaultPrevented || !ctx.navigate || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
    e.preventDefault()
    ctx.navigate(to)
  }
  return <a {...rest} href={hrefOf(ctx, to)} onClick={onClick}>{children}</a>
}

const isCurrent = (ctx, href) => {
  const path = (ctx.currentPath || '/').replace(/\/+$/, '') || '/'
  const target = href.split('?')[0].replace(/\/+$/, '') || '/'
  return target === '/' ? path === '/' : path === target || path.startsWith(`${target}/`)
}

function CartIconButton({ ctx, brand }) {
  if (ctx.mode === 'preview' || !ctx.onOpenCart) return null
  const n = ctx.cartCount || 0
  return (
    <button type='button' className='cw-icon-btn' onClick={ctx.onOpenCart} aria-label={`Cart, ${n} item${n === 1 ? '' : 's'}`}>
      <ShoppingCart size={20} aria-hidden />
      {n > 0 && <span aria-hidden style={{ position: 'absolute', top: -4, right: -4, minWidth: 20, height: 20, borderRadius: 999, background: brand.accent, color: brand.onAccent, fontSize: 12, fontWeight: 700, display: 'grid', placeItems: 'center', padding: '0 5px' }}>{n > 99 ? '99+' : n}</span>}
    </button>
  )
}

function MobileMenu({ open, onClose, links, ctx, content, business, brand }) {
  const panel = useRef(null)
  useEffect(() => {
    if (!open) return undefined
    const first = panel.current?.querySelector('button, a')
    first?.focus()
    const onKey = (e) => {
      if (e.key === 'Escape') onClose()
      if (e.key === 'Tab' && panel.current) {
        const items = [...panel.current.querySelectorAll('a, button')]
        if (!items.length) return
        if (e.shiftKey && document.activeElement === items[0]) { e.preventDefault(); items[items.length - 1].focus() }
        else if (!e.shiftKey && document.activeElement === items[items.length - 1]) { e.preventDefault(); items[0].focus() }
      }
    }
    document.addEventListener('keydown', onKey)
    const overflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => { document.removeEventListener('keydown', onKey); document.body.style.overflow = overflow }
  }, [open, onClose])
  if (!open) return null
  const tel = telHref(content.contact.phone)
  return (
    <div className='cw-drawer' onClick={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <div ref={panel} className='cw-drawer-panel' id='cw-mobile-menu' role='dialog' aria-modal='true' aria-label='Menu'>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
          <strong style={{ fontSize: 17 }}>{business.name}</strong>
          <button type='button' className='cw-icon-btn' onClick={onClose} aria-label='Close menu' style={{ borderColor: '#d1d5db' }}><X size={20} aria-hidden /></button>
        </div>
        <nav aria-label='Site'>
          {links.map((l) => (
            <SiteLink key={l.key} to={l.href} ctx={ctx} aria-current={isCurrent(ctx, l.href) ? 'page' : undefined} onClick={onClose}>
              {l.label}<ChevronRight size={18} aria-hidden />
            </SiteLink>
          ))}
        </nav>
        {tel && <a href={tel} style={{ marginTop: 12, justifyContent: 'center', background: brand.primary, color: brand.onPrimary, fontWeight: 700 }}><Phone size={16} aria-hidden style={{ marginRight: 8 }} />Call {content.contact.phone}</a>}
      </div>
    </div>
  )
}

export function SiteHeader({ content, business, ctx, brand }) {
  const [open, setOpen] = useState(false)
  const links = useMemo(() => navigationLinks(content), [content])
  const brandHeader = content.design.header === 'brand'
  const light = brandHeader && brand.onPrimary === '#ffffff'
  const tel = telHref(content.contact.phone)
  const contactPage = (content.pages || []).find((p) => p.status === 'published' && /contact/.test(p.slug))
  const collapsed = useNavFit(links)
  return (
    <header className='cw-header' style={{ background: brandHeader ? brand.primary : '#ffffff', color: brandHeader ? brand.onPrimary : '#111827' }}>
      <div className={collapsed.value ? 'cw-bar cw-collapsed' : 'cw-bar'} style={wrap} ref={collapsed.ref}>
        <SiteLink to='/' ctx={ctx} className='cw-brand' aria-label={`${business.name}, home`}>
          <Logo content={content} business={business} size={40} light={light} />
          <span className='cw-brand-name'>{business.name}</span>
        </SiteLink>
        <nav className='cw-nav' aria-label='Site'>
          {links.map((l) => <SiteLink key={l.key} to={l.href} ctx={ctx} aria-current={isCurrent(ctx, l.href) ? 'page' : undefined}>{l.label}</SiteLink>)}
        </nav>
        {contactPage
          ? <SiteLink to={`/${contactPage.slug}`} ctx={ctx} className='cw-cta' style={{ ...ctaStyle, background: brandHeader ? brand.accent : brand.primary, color: brandHeader ? brand.onAccent : brand.onPrimary }}>Contact us</SiteLink>
          : tel && <a href={tel} className='cw-cta' style={{ ...ctaStyle, background: brandHeader ? brand.accent : brand.primary, color: brandHeader ? brand.onAccent : brand.onPrimary }}><Phone size={16} aria-hidden /> Call us</a>}
        <CartIconButton ctx={ctx} brand={brand} />
        {links.length > 0 && (
          <button type='button' className='cw-icon-btn cw-menu-btn' aria-expanded={open} aria-controls='cw-mobile-menu' onClick={() => setOpen(true)} aria-label='Open menu'>
            <Menu size={20} aria-hidden />
          </button>
        )}
      </div>
      <MobileMenu open={open} onClose={() => setOpen(false)} links={links} ctx={ctx} content={content} business={business} brand={brand} />
    </header>
  )
}
// The desktop navigation only shows where it fits beside the business name. Below 900px CSS always uses
// the menu button; above that, the header measures what the links and the contact action need (remembered
// from the last time they were visible) and switches to the menu button when the bar is too narrow, so a
// long name or many pages never clips a link on a laptop-width screen.
const BRAND_MIN = 200
function useNavFit(links) {
  const ref = useRef(null)
  const need = useRef(0)
  const [value, setValue] = useState(false)
  useLayoutEffect(() => { need.current = 0; setValue(false) }, [links])
  useEffect(() => {
    const bar = ref.current
    if (!bar || typeof ResizeObserver === 'undefined') return undefined
    const measure = () => {
      const nav = bar.querySelector('.cw-nav')
      if (nav && nav.offsetParent !== null) {
        const cta = bar.querySelector('.cw-cta')
        const others = [...bar.children].filter((el) => !el.matches('.cw-brand,.cw-nav,.cw-cta,.cw-menu-btn'))
        const gap = parseFloat(getComputedStyle(bar).columnGap) || 0
        need.current = nav.scrollWidth + (cta ? cta.offsetWidth + gap : 0) + others.reduce((n, el) => n + el.offsetWidth + gap, 0) + gap + BRAND_MIN
      }
      if (need.current) setValue(bar.clientWidth < need.current)
    }
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(bar)
    return () => ro.disconnect()
  }, [links, value])
  return { ref, value }
}

const ctaStyle = { alignItems: 'center', gap: 6, minHeight: 44, padding: '0 16px', borderRadius: btnRadius(), fontWeight: 700, textDecoration: 'none', whiteSpace: 'nowrap' }

function EmergencyStrip({ content }) {
  const phone = content.emergency.phone
  if (!phone) return null
  return (
    <div role='region' aria-label='Emergency' style={{ background: '#b91c1c', color: '#fff' }}>
      <div style={{ ...wrap, display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center', justifyContent: 'center', minHeight: 44, fontWeight: 600, textAlign: 'center' }}>
        <Siren size={18} aria-hidden /> <span>Emergency? Call</span>
        <a href={telHref(phone)} style={{ color: '#fff', fontSize: 18, fontWeight: 800 }}>{phone}</a>
        {content.emergency.note && <span style={{ fontWeight: 400 }}>· {content.emergency.note}</span>}
      </div>
    </div>
  )
}

export function SiteFooter({ content, business, ctx, brand }) {
  const links = navigationLinks(content, 'footer')
  const socials = Object.entries(content.social).filter(([, url]) => url)
  const c = content.contact
  return (
    <footer style={{ background: '#0b1220', color: '#e5e7eb', borderTop: `4px solid ${brand.primary}`, padding: 'clamp(28px,5vw,48px) 0 24px', fontSize: 14 }}>
      <div style={wrap}>
        <div className='cw-footer-cols'>
          <div>
            <p style={{ margin: '0 0 8px', fontWeight: 800, fontSize: 17, color: '#fff' }}>{business.name}</p>
            {content.about.tagline && <p style={{ margin: 0, lineHeight: 1.6, color: '#cbd5e1' }}>{content.about.tagline}</p>}
          </div>
          {links.length > 0 && (
            <nav aria-label='Footer'>
              <p style={{ margin: '0 0 8px', fontWeight: 700, color: '#fff' }}>Information</p>
              <ul role='list' style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: 2 }}>
                {links.map((l) => <li key={l.key}><SiteLink to={l.href} ctx={ctx} style={{ color: '#e5e7eb', display: 'inline-flex', minHeight: 36, alignItems: 'center' }}>{l.label}</SiteLink></li>)}
              </ul>
            </nav>
          )}
          <div>
            <p style={{ margin: '0 0 8px', fontWeight: 700, color: '#fff' }}>Contact</p>
            <div style={{ display: 'grid', gap: 6 }}>
              {c.phone && <a href={telHref(c.phone)} style={{ color: '#e5e7eb' }}>{c.phone}</a>}
              {c.email && <a href={`mailto:${c.email}`} style={{ color: '#e5e7eb', overflowWrap: 'anywhere' }}>{c.email}</a>}
              {[c.address, c.city, c.state].filter(Boolean).length > 0 && <span style={{ color: '#cbd5e1' }}>{[c.address, c.city, c.state].filter(Boolean).join(', ')}</span>}
              {socials.length > 0 && (
                <ul role='list' aria-label='Social media' style={{ listStyle: 'none', margin: '6px 0 0', padding: 0, display: 'flex', flexWrap: 'wrap', gap: 10 }}>
                  {socials.map(([k, url]) => <li key={k}><a href={url} target='_blank' rel='noopener noreferrer' style={{ color: '#e5e7eb', textTransform: 'capitalize' }}>{k === 'x' ? 'X' : k}</a></li>)}
                </ul>
              )}
            </div>
          </div>
        </div>
        <p style={{ margin: '28px 0 0', paddingTop: 16, borderTop: '1px solid #1f2937', color: '#94a3b8', fontSize: 13 }}>
          © {new Date().getFullYear()} {business.name} · Payments are processed securely by Paystack through CareFind.
        </p>
      </div>
    </footer>
  )
}

// ── Sections ─────────────────────────────────────────────────────────────────────────────────────────────────────

function Heading({ first, id, children, style }) {
  if (!children) return null
  const Tag = first ? 'h1' : 'h2'
  return <Tag id={id} style={{ margin: '0 0 20px', fontSize: first ? 'clamp(28px,4.6vw,44px)' : 'clamp(22px,3.2vw,32px)', lineHeight: 1.15, ...style }}>{children}</Tag>
}

function Paragraphs({ text, style }) {
  if (!text) return null
  return text.split(/\n{2,}/).map((para, i) => <p key={i} style={{ margin: '0 0 14px', lineHeight: 1.7, whiteSpace: 'pre-line', color: '#374151', ...style }}>{para}</p>)
}

function Button({ to, ctx, children, solid, brand, color, textColor }) {
  if (!to || !children) return null
  const bg = color || brand.primary
  return (
    <SiteLink to={to} ctx={ctx} style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', minHeight: 46, padding: '0 22px', borderRadius: btnRadius(), fontWeight: 700, textDecoration: 'none', border: `2px solid ${bg}`, background: solid ? bg : 'transparent', color: solid ? (textColor || brand.onPrimary) : bg }}>
      {children}
    </SiteLink>
  )
}

function useProducts(ctx, args) {
  const key = JSON.stringify(args)
  const [state, setState] = useState({ loading: !!ctx.loadProducts, error: '', items: [], categories: [] })
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    if (!ctx.loadProducts) return undefined
    let live = true
    setState((s) => ({ ...s, loading: true, error: '' }))
    Promise.resolve(ctx.loadProducts(JSON.parse(key)))
      .then((r) => { if (live) setState({ loading: false, error: '', items: r?.items || [], categories: r?.categories || [] }) })
      .catch((err) => { if (live) setState({ loading: false, error: err?.message || 'Products could not be loaded.', items: [], categories: [] }) })
    return () => { live = false }
  }, [ctx.loadProducts, key, attempt]) // eslint-disable-line react-hooks/exhaustive-deps
  return { ...state, retry: () => setAttempt((n) => n + 1) }
}

// One product card for every product list on the site: image, name (to its page), price, availability, Add to cart and
// Buy now. Respects the same ordering rules everywhere (orderBlock in sections.jsx).
export function ProductCard({ item, ctx, brand, compact }) {
  return (
    <li style={{ border: '1px solid #e5e7eb', borderRadius: radius(14), padding: 12, display: 'flex', flexDirection: compact ? 'row' : 'column', gap: compact ? 12 : 8, background: '#fff', minWidth: 0 }}>
      <div style={compact ? { width: 88, flex: 'none' } : undefined}>
        {ctx.productHref ? <SiteLink to={ctx.productHref(item)} ctx={ctx} tabIndex={-1} aria-hidden><ProductImage item={item} /></SiteLink> : <ProductImage item={item} />}
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8, minWidth: 0, flex: 1 }}>
        <h3 style={{ margin: 0, fontSize: 15, lineHeight: 1.35 }}>
          {ctx.productHref ? <SiteLink to={ctx.productHref(item)} ctx={ctx} style={{ color: 'inherit', textDecoration: 'none' }}>{item.name}</SiteLink> : item.name}
        </h3>
        {item.generic_name && <p style={{ margin: 0, fontSize: 13, color: '#6b7280' }}>{item.generic_name}</p>}
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6, flexWrap: 'wrap', marginTop: 'auto' }}>
          <strong>{formatNaira(item.price_kobo)}</strong><Availability item={item} />
        </div>
        <AddToCart item={item} ctx={ctx} brand={brand} compact />
      </div>
    </li>
  )
}

export function ProductGridList({ items, ctx, brand, columns = '4', compact }) {
  return (
    <ul role='list' className={`cw-grid${compact ? ' cw-compact' : ''}`} style={{ listStyle: 'none', margin: 0, padding: 0, '--cw-cols': compact ? Math.min(Number(columns), 2) : columns }}>
      {items.map((item) => <ProductCard key={item.listing_id} item={item} ctx={ctx} brand={brand} compact={compact} />)}
    </ul>
  )
}

function ProductsState({ state, empty }) {
  if (state.loading) return <p role='status' style={{ color: '#6b7280' }}>Loading products…</p>
  if (state.error) return <div role='alert' style={{ padding: 16, borderRadius: 12, background: '#fef2f2', color: '#991b1b' }}>Products could not be loaded. <button type='button' onClick={state.retry} style={{ background: 'none', border: 0, color: 'inherit', textDecoration: 'underline', cursor: 'pointer', minHeight: 44 }}>Try again</button></div>
  if (!state.items.length) return <p style={{ color: '#6b7280' }}>{empty}</p>
  return null
}

function ProductGridSection({ props, ctx, brand, first }) {
  const state = useProducts(ctx, { category: props.category, sort: props.sort, limit: props.limit })
  const shopLink = props.category ? `/shop?category=${encodeURIComponent(props.category)}` : '/shop'
  return (
    <div style={wrap}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 12, flexWrap: 'wrap' }}>
        <Heading first={first}>{props.heading || 'Products'}</Heading>
        <SiteLink to={shopLink} ctx={ctx} style={{ color: brand.primary, fontWeight: 600, minHeight: 44, display: 'inline-flex', alignItems: 'center' }}>View all</SiteLink>
      </div>
      <ProductsState state={state} empty='No products are available here yet.' />
      {!state.loading && !state.error && state.items.length > 0 && <ProductGridList items={state.items} ctx={ctx} brand={brand} columns={props.columns} compact={props.style === 'compact'} />}
    </div>
  )
}

function CategoriesSection({ props, ctx, brand, first }) {
  const state = useProducts(ctx, { limit: 1 })
  return (
    <div style={wrap}>
      <Heading first={first}>{props.heading || 'Shop by category'}</Heading>
      {state.loading && <p role='status' style={{ color: '#6b7280' }}>Loading categories…</p>}
      {!state.loading && state.categories.length === 0 && <p style={{ color: '#6b7280' }}>Categories appear here once products are on sale.</p>}
      {state.categories.length > 0 && (
        <ul role='list' className='cw-grid' style={{ listStyle: 'none', margin: 0, padding: 0, '--cw-cols': 4 }}>
          {state.categories.map((c) => (
            <li key={c}>
              <SiteLink to={`/categories/${categorySlug(c)}`} ctx={ctx} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, minHeight: 72, padding: '14px 16px', borderRadius: radius(14), border: `1px solid ${brand.primary}33`, background: `${brand.primary}0d`, color: '#111827', textDecoration: 'none', fontWeight: 700, textTransform: 'capitalize' }}>
                {c}<ChevronRight size={18} aria-hidden color={brand.primary} />
              </SiteLink>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

function FaqSection({ props, first }) {
  return (
    <div style={{ ...wrap, maxWidth: 860 }}>
      <Heading first={first}>{props.heading || 'Frequently asked questions'}</Heading>
      {props.items.length === 0 ? <p style={{ color: '#6b7280' }}>Questions will appear here.</p> : (
        <div style={{ display: 'grid', gap: 10 }}>
          {props.items.map((q, i) => (
            <details key={i} style={{ border: '1px solid #e5e7eb', borderRadius: radius(12), padding: '0 16px', background: '#fff' }}>
              <summary style={{ cursor: 'pointer', minHeight: 52, display: 'flex', alignItems: 'center', fontWeight: 700, lineHeight: 1.4 }}>{q.question}</summary>
              <div style={{ paddingBottom: 12 }}><Paragraphs text={q.answer} /></div>
            </details>
          ))}
        </div>
      )}
    </div>
  )
}

const SECTION_COMPONENTS = {
  template_home: ({ template, content, business, catalogue, reviews, ctx }) => {
    const def = getTemplate(template)
    if (!def) return null
    const Component = def.component
    return <Component template={def.key} content={content} business={business} catalogue={catalogue || EMPTY_CATALOGUE} reviews={reviews} ctx={{ ...ctx, embedded: true }} />
  },
  hero: ({ props, ctx, brand, first }) => {
    const img = props.imageUrl
    return (
      <div className='cw-hero' style={{ background: img ? `linear-gradient(90deg, rgba(0,0,0,.62), rgba(0,0,0,.25)), url("${img}") center / cover no-repeat` : `linear-gradient(135deg, ${brand.primary}, ${brand.primary}cc)`, color: img ? '#fff' : brand.onPrimary }}>
        <div style={{ ...pageWrap, width: '100%' }}>
          <div style={{ maxWidth: 680 }}>
            <Heading first={first} style={{ color: 'inherit' }}>{props.heading}</Heading>
            {props.text && <p style={{ margin: '0 0 22px', fontSize: 'clamp(16px,2.2vw,19px)', lineHeight: 1.6, whiteSpace: 'pre-line' }}>{props.text}</p>}
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12 }}>
              <Button to={props.primaryHref} ctx={ctx} brand={brand} solid color={img ? brand.accent : brand.onPrimary} textColor={img ? brand.onAccent : brand.primary}>{props.primaryLabel}</Button>
              <Button to={props.secondaryHref} ctx={ctx} brand={brand} color={img ? '#ffffff' : brand.onPrimary}>{props.secondaryLabel}</Button>
            </div>
          </div>
        </div>
      </div>
    )
  },
  about: ({ props, content, business, first }) => (
    <div style={{ ...wrap, maxWidth: 900 }}>
      <Heading first={first}>{props.heading || content.about.headline || `About ${business.name}`}</Heading>
      {props.heading && content.about.headline && <p style={{ margin: '0 0 12px', fontSize: 19, fontWeight: 600 }}>{content.about.headline}</p>}
      {content.about.tagline && <p style={{ margin: '0 0 14px', fontSize: 18, color: '#374151' }}>{content.about.tagline}</p>}
      <Paragraphs text={content.about.description} />
      {content.about.established && <p style={{ margin: 0, color: '#6b7280' }}>Serving customers since {content.about.established}.</p>}
    </div>
  ),
  text: ({ props, first }) => (
    <div style={{ ...wrap, maxWidth: 860 }}>
      <Heading first={first}>{props.heading}</Heading>
      <Paragraphs text={props.body} />
    </div>
  ),
  text_image: ({ props, ctx, brand, first }) => (
    <div style={wrap} className={`cw-split${props.imagePosition === 'left' ? ' cw-img-left' : ''}`}>
      <div>
        <Heading first={first}>{props.heading}</Heading>
        <Paragraphs text={props.body} />
        {props.linkHref && props.linkLabel && <Button to={props.linkHref} ctx={ctx} brand={brand}>{props.linkLabel}</Button>}
      </div>
      {props.imageUrl
        ? <img src={props.imageUrl} alt='' loading='lazy' style={{ width: '100%', aspectRatio: '4/3', objectFit: 'cover', borderRadius: radius(18), display: 'block' }} />
        : <div aria-hidden style={{ aspectRatio: '4/3', borderRadius: radius(18), background: `${brand.primary}14` }} />}
    </div>
  ),
  product_grid: ProductGridSection,
  categories: CategoriesSection,
  promo_banner: ({ props, ctx, brand }) => {
    const bg = props.tone === 'primary' ? brand.primary : brand.accent
    const fg = props.tone === 'primary' ? brand.onPrimary : brand.onAccent
    return (
      <div style={wrap}>
        <div style={{ background: bg, color: fg, borderRadius: radius(20), padding: 'clamp(20px,4vw,36px)', display: 'flex', flexWrap: 'wrap', gap: 16, alignItems: 'center', justifyContent: 'space-between' }}>
          <div style={{ minWidth: 0, flex: '1 1 280px' }}>
            {props.heading && <h2 style={{ margin: 0, fontSize: 'clamp(20px,3vw,28px)' }}>{props.heading}</h2>}
            {props.text && <p style={{ margin: '8px 0 0', lineHeight: 1.6, whiteSpace: 'pre-line' }}>{props.text}</p>}
          </div>
          <Button to={props.buttonHref} ctx={ctx} brand={brand} solid color={fg} textColor={bg}>{props.buttonLabel}</Button>
        </div>
      </div>
    )
  },
  features: ({ props, brand, first }) => (
    <div style={wrap}>
      <Heading first={first}>{props.heading}</Heading>
      {props.intro && <p style={{ margin: '-8px 0 20px', color: '#4b5563', maxWidth: 680, lineHeight: 1.6 }}>{props.intro}</p>}
      {props.items.length === 0 ? <p style={{ color: '#6b7280' }}>Points will appear here.</p> : (
        <ul role='list' style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: 16, gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 240px), 1fr))' }}>
          {props.items.map((x, i) => (
            <li key={i} style={{ background: '#fff', border: '1px solid #e5e7eb', borderTop: `4px solid ${brand.primary}`, borderRadius: radius(14), padding: 18 }}>
              <h3 style={{ margin: '0 0 6px', fontSize: 17 }}>{x.title}</h3>
              {x.description && <p style={{ margin: 0, color: '#4b5563', lineHeight: 1.55, whiteSpace: 'pre-line' }}>{x.description}</p>}
            </li>
          ))}
        </ul>
      )}
    </div>
  ),
  gallery: ({ props, first }) => (
    <div style={wrap}>
      <Heading first={first}>{props.heading}</Heading>
      {props.images.length === 0 ? <p style={{ color: '#6b7280' }}>Images will appear here.</p> : (
        <ul role='list' style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: 12, gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 220px), 1fr))' }}>
          {props.images.map((img, i) => (
            <li key={i}>
              <figure style={{ margin: 0 }}>
                <img src={img.url} alt={img.caption || ''} loading='lazy' style={{ width: '100%', aspectRatio: '4/3', objectFit: 'cover', borderRadius: radius(12), display: 'block' }} />
                {img.caption && <figcaption style={{ fontSize: 13, color: '#4b5563', marginTop: 6 }}>{img.caption}</figcaption>}
              </figure>
            </li>
          ))}
        </ul>
      )}
    </div>
  ),
  testimonials: ({ props, first }) => (
    <div style={wrap}>
      <Heading first={first}>{props.heading}</Heading>
      {props.items.length === 0 ? <p style={{ color: '#6b7280' }}>Quotes will appear here.</p> : (
        <ul role='list' style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: 16, gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 280px), 1fr))' }}>
          {props.items.map((t, i) => (
            <li key={i} style={{ background: '#fff', border: '1px solid #e5e7eb', borderRadius: radius(14), padding: 20 }}>
              <blockquote style={{ margin: 0, lineHeight: 1.6 }}>“{t.quote}”</blockquote>
              {t.author && <p style={{ margin: '10px 0 0', fontWeight: 600, fontSize: 14 }}>— {t.author}</p>}
            </li>
          ))}
        </ul>
      )}
    </div>
  ),
  faq: FaqSection,
  contact_details: ({ props, content, brand, first }) => (
    <div style={wrap}>
      <Heading first={first}>{props.heading || 'Contact us'}</Heading>
      <div style={{ display: 'grid', gap: 18 }}>
        <ContactActions contact={content.contact} brand={brand} />
        <Address contact={content.contact} />
      </div>
    </div>
  ),
  contact_form: ({ props, template, content, ctx, brand }) => (
    <div style={{ ...wrap, maxWidth: 860 }}>
      {content.enquiries.enabled
        ? <EnquiryForm template={template} content={content} ctx={ctx} brand={brand} title={props.heading || 'Send us a message'} />
        : <p style={{ color: '#6b7280' }}>The contact form is turned off. Please call or email us.</p>}
    </div>
  ),
  hours: ({ props, content, ctx, first }) => (
    <div style={{ ...wrap, maxWidth: 640 }}>
      <Heading first={first}>{props.heading || 'Opening hours'}</Heading>
      <div style={{ marginBottom: 12 }}><OpenBadge hours={content.hours} timeZone={ctx.timeZone} /></div>
      <HoursTable hours={content.hours} />
      {Object.values(content.hours).every((d) => d?.closed !== false) && !content.hours.note && <p style={{ color: '#6b7280', display: 'flex', gap: 6, alignItems: 'center' }}><Clock size={16} aria-hidden /> Opening hours are not listed yet.</p>}
    </div>
  ),
  location: ({ props, content, first }) => (
    <div style={{ ...wrap, maxWidth: 860 }}>
      <Heading first={first}>{props.heading || 'Find us'}</Heading>
      <Address contact={content.contact} />
      {props.note && <div style={{ marginTop: 14 }}><Paragraphs text={props.note} /></div>}
    </div>
  ),
  cta: ({ props, ctx, brand, first }) => (
    <div style={{ ...wrap, textAlign: 'center', maxWidth: 760 }}>
      <Heading first={first}>{props.heading}</Heading>
      {props.text && <p style={{ margin: '0 0 20px', color: '#4b5563', lineHeight: 1.6, whiteSpace: 'pre-line' }}>{props.text}</p>}
      <Button to={props.buttonHref} ctx={ctx} brand={brand} solid>{props.buttonLabel}</Button>
    </div>
  ),
}

// Sections that draw their own full-width band (no padding added around them).
const FULL_BLEED = new Set(['template_home', 'hero'])

export function PageSections({ page, template, content, business, catalogue, reviews, ctx, brand }) {
  const visible = page.sections.filter((s) => !s.hidden && SECTION_TYPES[s.type])
  if (!visible.length) {
    return <div style={{ ...pageWrap }}><h1 style={{ marginTop: 0 }}>{page.title}</h1><p style={{ color: '#6b7280' }}>This page has no content yet.</p></div>
  }
  return visible.map((s, i) => {
    const Component = SECTION_COMPONENTS[s.type]
    const first = i === 0 && s.type !== 'template_home'
    const node = <Component props={s.props} template={template} content={content} business={business} catalogue={catalogue} reviews={reviews} ctx={ctx} brand={brand} first={first} />
    if (FULL_BLEED.has(s.type)) return <section key={s.id} data-section={s.type}>{node}</section>
    // alternating bands keep long pages readable; the design's band colour applies
    return <section key={s.id} data-section={s.type} style={{ ...sectionPad, background: i % 2 ? band() : '#ffffff' }}>{node}</section>
  })
}

export function NotFoundBlock({ ctx, brand, title = 'Page not found', message = 'This page does not exist or is not published.' }) {
  return (
    <div style={{ ...pageWrap, textAlign: 'center' }}>
      <h1 style={{ marginTop: 0 }}>{title}</h1>
      <p style={{ color: '#4b5563' }}>{message}</p>
      <Button to='/' ctx={ctx} brand={brand} solid>Go to the home page</Button>
    </div>
  )
}

export default function SiteRenderer({ template, content: raw, business, page, catalogue = EMPTY_CATALOGUE, reviews = null, ctx = {}, children }) {
  const content = useMemo(() => normalizeContent(raw, template), [raw, template])
  const brand = useBrand(content)
  const fullCtx = { mode: 'live', timeZone: 'Africa/Lagos', currentPath: '/', ...ctx }
  const vars = designVars(content.design, content.branding)
  const mainId = useId().replace(/:/g, '')
  const biz = business || { name: '' }
  return (
    <div className='cw-root' data-website-template={template} data-mode={fullCtx.mode} data-website-design={content.design.preset || undefined}
      style={{ ...vars, fontFamily: font, color: '#111827', background: '#fff' }}>
      <style>{SITE_CSS}{vars['--site-heading-font'] ? '[data-website-template] :is(h1,h2,h3){font-family:var(--site-heading-font)}' : ''}</style>
      <a className='cw-skip' href={`#${mainId}`}>Skip to content</a>
      <EmergencyStrip content={content} />
      <SiteHeader content={content} business={biz} ctx={fullCtx} brand={brand} />
      <main id={mainId} className='cw-main' tabIndex={-1} style={{ outline: 'none' }}>
        {children ?? (page
          ? <PageSections page={page} template={template} content={content} business={biz} catalogue={catalogue} reviews={reviews} ctx={fullCtx} brand={brand} />
          : <NotFoundBlock ctx={fullCtx} brand={brand} />)}
      </main>
      <SiteFooter content={content} business={biz} ctx={fullCtx} brand={brand} />
    </div>
  )
}
