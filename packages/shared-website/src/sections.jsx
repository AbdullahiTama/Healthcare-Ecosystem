// Building blocks the industry templates compose. Each template arranges these differently (and adds its own), so the
// layouts differ while forms, product cards, hours and contact behave the same everywhere.
//
// Nothing here fetches: the hosting app passes catalogue data and callbacks in `ctx` (see WebsiteRenderer). In preview
// mode ordering and enquiries are visibly disabled, so a CareHub preview can never create an order or an enquiry.
import { useState } from 'react'
import { Clock, ExternalLink, Mail, MapPin, MessageCircle, Minus, Phone, Plus, Search, ShoppingCart, Star, ImageOff } from 'lucide-react'
import {
  AVAILABILITY_LABELS, DAYS, enquiryKinds, enquiryProblems, formatNaira, isAppointment, mailHref, mapHref, openState, readableOn,
  telHref, whatsappHref,
} from './content.js'

// Design tokens from the template gallery arrive as CSS custom properties (designs.js → WebsiteRenderer). Every read
// falls back to the original value, so a site without a design renders unchanged.
export const font = "var(--site-font, 'Inter', 'Segoe UI', system-ui, -apple-system, sans-serif)"
export const radius = (px) => `var(--site-radius, ${px}px)`
export const radiusSm = (px) => `var(--site-radius-sm, ${px}px)`
export const btnRadius = (px = 999) => `var(--site-btn-radius, ${px}px)`
export const band = (fallback = '#f9fafb') => `var(--site-band, ${fallback})`
export const wrap = { maxWidth: 1160, margin: '0 auto', padding: '0 clamp(16px, 4vw, 32px)' }
export const sectionPad = { padding: 'clamp(40px, 7vw, 72px) 0' }
// A padded page column: `wrap` and `sectionPad` together (spreading both would drop the side padding).
export const pageWrap = { ...wrap, padding: 'clamp(40px, 7vw, 72px) clamp(16px, 4vw, 32px)' }

export function useBrand(content) {
  const primary = content.branding.primaryColor
  const accent = content.branding.accentColor
  return { primary, accent, onPrimary: readableOn(primary), onAccent: readableOn(accent) }
}

export function SectionTitle({ id, eyebrow, title, intro, align = 'left', color }) {
  return (
    <div style={{ marginBottom: 28, textAlign: align }}>
      {eyebrow && <p style={{ margin: '0 0 6px', fontSize: 12, fontWeight: 700, letterSpacing: '.12em', textTransform: 'uppercase', color }}>{eyebrow}</p>}
      <h2 id={id} style={{ margin: 0, fontSize: 'clamp(22px, 3.2vw, 32px)', lineHeight: 1.2 }}>{title}</h2>
      {intro && <p style={{ margin: '10px 0 0', color: '#4b5563', maxWidth: 680, marginInline: align === 'center' ? 'auto' : 0, lineHeight: 1.6 }}>{intro}</p>}
    </div>
  )
}

export function ActionLink({ href, children, solid, color, textColor, ...rest }) {
  if (!href) return null
  const external = href.startsWith('https:')
  return (
    <a href={href} {...(external ? { target: '_blank', rel: 'noopener noreferrer' } : {})} {...rest}
      style={{ display: 'inline-flex', alignItems: 'center', gap: 8, minHeight: 44, padding: '0 18px', borderRadius: btnRadius(), fontWeight: 600, fontSize: 15, textDecoration: 'none',
        background: solid ? color : 'transparent', color: solid ? textColor : color, border: `2px solid ${color}` }}>
      {children}
    </a>
  )
}

// `inverse`: the actions sit on the brand colour (a full-colour banner), so they take the text colour that reads on it.
export function ContactActions({ contact, brand, light, inverse }) {
  const color = inverse ? brand.onPrimary : light ? '#ffffff' : brand.primary
  const textColor = inverse ? brand.primary : light ? brand.primary : brand.onPrimary
  return (
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10 }}>
      <ActionLink href={telHref(contact.phone)} solid color={color} textColor={textColor}><Phone size={16} aria-hidden /> Call</ActionLink>
      <ActionLink href={whatsappHref(contact.whatsapp)} color={color}><MessageCircle size={16} aria-hidden /> WhatsApp</ActionLink>
      <ActionLink href={mailHref(contact.email)} color={color}><Mail size={16} aria-hidden /> Email</ActionLink>
    </div>
  )
}

export function OpenBadge({ hours, timeZone }) {
  const state = openState(hours, new Date(), timeZone)
  if (!state) return null
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '4px 10px', borderRadius: 999, fontSize: 13, fontWeight: 600,
      background: state.open ? '#dcfce7' : '#f3f4f6', color: state.open ? '#166534' : '#374151' }}>
      <Clock size={14} aria-hidden /> {state.label}
    </span>
  )
}

export function HoursTable({ hours, compact }) {
  const rows = DAYS.map(([key, name]) => [name, hours[key]])
  if (rows.every(([, d]) => d.closed)) return null
  return (
    <div>
      <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: compact ? 14 : 15 }}>
        <caption style={{ position: 'absolute', width: 1, height: 1, overflow: 'hidden', clip: 'rect(0 0 0 0)' }}>Opening hours</caption>
        <tbody>
          {rows.map(([name, d]) => (
            <tr key={name} style={{ borderBottom: '1px solid #e5e7eb' }}>
              <th scope='row' style={{ textAlign: 'left', fontWeight: 500, padding: '7px 0' }}>{name}</th>
              <td style={{ textAlign: 'right', padding: '7px 0', color: d.closed ? '#6b7280' : 'inherit' }}>{d.closed ? 'Closed' : `${d.open} – ${d.close}`}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {hours.note && <p style={{ fontSize: 13, color: '#4b5563', margin: '8px 0 0' }}>{hours.note}</p>}
    </div>
  )
}

export function Address({ contact }) {
  const line = [contact.address, contact.city, contact.state].filter(Boolean).join(', ')
  if (!line) return null
  const map = mapHref(contact)
  return (
    <p style={{ display: 'flex', gap: 8, alignItems: 'flex-start', margin: 0, lineHeight: 1.5 }}>
      <MapPin size={18} aria-hidden style={{ flex: 'none', marginTop: 2 }} />
      <span>{line}{map && <> · <a href={map} target='_blank' rel='noopener noreferrer'>Get directions<ExternalLink size={12} aria-hidden style={{ marginLeft: 3 }} /></a></>}</span>
    </p>
  )
}

export function CardList({ items, columns = 3, brand, icon: Icon }) {
  if (!items?.length) return null
  return (
    <ul role='list' style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: 16, gridTemplateColumns: `repeat(auto-fill, minmax(min(100%, ${columns === 2 ? 320 : 240}px), 1fr))` }}>
      {items.map((x) => (
        <li key={x.title} style={{ background: '#fff', border: '1px solid #e5e7eb', borderRadius: radius(14), overflow: 'hidden' }}>
          {x.imageUrl && <img src={x.imageUrl} alt='' loading='lazy' style={{ width: '100%', aspectRatio: '16/9', objectFit: 'cover', display: 'block' }} />}
          <div style={{ padding: 18 }}>
            {Icon && <Icon size={22} aria-hidden color={brand?.primary} />}
            <h3 style={{ margin: Icon ? '10px 0 6px' : '0 0 6px', fontSize: 17 }}>{x.title}</h3>
            {x.description && <p style={{ margin: 0, color: '#4b5563', lineHeight: 1.55, fontSize: 15 }}>{x.description}</p>}
          </div>
        </li>
      ))}
    </ul>
  )
}

export function Tags({ items, brand }) {
  if (!items?.length) return null
  return (
    <ul role='list' style={{ listStyle: 'none', padding: 0, margin: 0, display: 'flex', flexWrap: 'wrap', gap: 8 }}>
      {items.map((t) => (
        <li key={t} style={{ padding: '6px 14px', borderRadius: 999, border: `1px solid ${brand.primary}33`, background: `${brand.primary}0d`, fontSize: 14 }}>{t}</li>
      ))}
    </ul>
  )
}

export function Testimonials({ items, reviews, showReviews, brand, scroll }) {
  const quotes = items || []
  const rv = showReviews && reviews?.count ? reviews : null
  if (!quotes.length && !rv) return null
  return (
    <div>
      {rv && (
        <p style={{ display: 'flex', alignItems: 'center', gap: 6, margin: '0 0 18px', fontWeight: 600 }}>
          <Star size={18} aria-hidden fill={brand.accent} color={brand.accent} />
          {rv.average != null ? `${Number(rv.average).toFixed(1)} out of 5` : ''} from {rv.count} CareFind review{rv.count === 1 ? '' : 's'}
        </p>
      )}
      <ul role='list' style={{ listStyle: 'none', margin: 0, padding: 0, display: scroll ? 'flex' : 'grid', gap: 16, overflowX: scroll ? 'auto' : undefined,
        gridTemplateColumns: scroll ? undefined : 'repeat(auto-fill, minmax(min(100%, 280px), 1fr))', scrollSnapType: scroll ? 'x mandatory' : undefined }}>
        {quotes.map((t, i) => (
          <li key={`q${i}`} style={{ flex: scroll ? '0 0 min(85%, 340px)' : undefined, scrollSnapAlign: 'start', background: '#fff', border: '1px solid #e5e7eb', borderRadius: radius(14), padding: 20 }}>
            <blockquote style={{ margin: 0, lineHeight: 1.6 }}>“{t.quote}”</blockquote>
            {t.author && <p style={{ margin: '10px 0 0', fontWeight: 600, fontSize: 14 }}>— {t.author}</p>}
          </li>
        ))}
        {(rv?.items || []).map((r, i) => (
          <li key={`r${i}`} style={{ flex: scroll ? '0 0 min(85%, 340px)' : undefined, scrollSnapAlign: 'start', background: '#fff', border: '1px solid #e5e7eb', borderRadius: radius(14), padding: 20 }}>
            <p style={{ margin: '0 0 6px' }} aria-label={`${r.rating} out of 5 stars`}>{'★'.repeat(r.rating)}<span style={{ color: '#d1d5db' }}>{'★'.repeat(5 - r.rating)}</span></p>
            {r.comment && <p style={{ margin: 0, lineHeight: 1.6 }}>{r.comment}</p>}
            <p style={{ margin: '8px 0 0', fontSize: 12, color: '#6b7280' }}>Verified CareFind review</p>
          </li>
        ))}
      </ul>
    </div>
  )
}

export function Promotions({ items, brand }) {
  if (!items?.length) return null
  return (
    <ul role='list' style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: 14, gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 300px), 1fr))' }}>
      {items.map((p) => (
        <li key={p.title} style={{ borderRadius: radius(16), padding: '20px 22px', background: brand.accent, color: brand.onAccent }}>
          <p style={{ margin: 0, fontWeight: 700, fontSize: 18 }}>{p.title}</p>
          {p.body && <p style={{ margin: '6px 0 0', lineHeight: 1.5 }}>{p.body}</p>}
          {p.endsOn && <p style={{ margin: '8px 0 0', fontSize: 13, opacity: 0.9 }}>Until {p.endsOn}</p>}
        </li>
      ))}
    </ul>
  )
}

// ── Products ───────────────────────────────────────────────────────────────────

export function Quantity({ value, max, onChange, label }) {
  return (
    <div role='group' aria-label={`Quantity for ${label}`} style={{ display: 'inline-flex', alignItems: 'center', border: '1px solid #d1d5db', borderRadius: 999 }}>
      <button type='button' aria-label='Decrease quantity' disabled={value <= 1} onClick={() => onChange(value - 1)} style={qtyBtn}><Minus size={14} aria-hidden /></button>
      <span aria-live='polite' style={{ minWidth: 28, textAlign: 'center', fontWeight: 600 }}>{value}</span>
      <button type='button' aria-label='Increase quantity' disabled={value >= max} onClick={() => onChange(value + 1)} style={qtyBtn}><Plus size={14} aria-hidden /></button>
    </div>
  )
}
const qtyBtn = { width: 36, height: 36, border: 0, background: 'transparent', cursor: 'pointer', display: 'grid', placeItems: 'center', borderRadius: 999 }

export function orderBlock(item, ctx) {
  if (ctx.mode === 'preview') return 'Ordering is turned off in preview.'
  if (!ctx.commerceEnabled) return 'Online ordering is not available for this business yet.'
  if (item.availability === 'out_of_stock' || !item.max_order_qty) return 'Out of stock.'
  return null
}

export function AddToCart({ item, ctx, brand, compact }) {
  const [qty, setQty] = useState(1)
  const [added, setAdded] = useState(false)
  const block = orderBlock(item, ctx)
  const add = async () => {
    await ctx.onAddToCart?.(item, qty)
    setAdded(true)
    setTimeout(() => setAdded(false), 2500)
  }
  return (
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
      {!block && !compact && <Quantity value={qty} max={item.max_order_qty} onChange={setQty} label={item.name} />}
      <button type='button' onClick={add} disabled={!!block} title={block || undefined} aria-label={`Add ${item.name} to cart`}
        style={{ minHeight: 40, padding: '0 16px', borderRadius: btnRadius(), border: 0, fontWeight: 600, cursor: block ? 'not-allowed' : 'pointer',
          background: block ? '#e5e7eb' : brand.primary, color: block ? '#6b7280' : brand.onPrimary, display: 'inline-flex', alignItems: 'center', gap: 6 }}>
        <ShoppingCart size={15} aria-hidden /> {added ? 'Added' : 'Add to cart'}
      </button>
      {!block && ctx.onBuyNow && (
        <button type='button' onClick={() => ctx.onBuyNow(item, qty)} aria-label={`Buy ${item.name} now`}
          style={{ minHeight: 40, padding: '0 14px', borderRadius: btnRadius(), border: `2px solid ${brand.primary}`, background: '#fff', color: brand.primary, fontWeight: 700, cursor: 'pointer' }}>
          Buy now
        </button>
      )}
      <span role='status' style={{ fontSize: 12, color: '#6b7280' }}>{added ? `${qty} added to your cart` : block && block !== 'Out of stock.' ? block : ''}</span>
    </div>
  )
}

export function Availability({ item }) {
  const tone = { in_stock: ['#166534', '#dcfce7'], low_stock: ['#92400e', '#fef3c7'], out_of_stock: ['#991b1b', '#fee2e2'] }[item.availability] || ['#374151', '#f3f4f6']
  return <span style={{ fontSize: 12, fontWeight: 600, padding: '2px 8px', borderRadius: 999, color: tone[0], background: tone[1] }}>{AVAILABILITY_LABELS[item.availability] || 'Availability unknown'}</span>
}

export function ProductImage({ item, ratio = '1/1', radius = radiusSm(12) }) {
  const src = item.images?.[0]
  if (!src) return <div aria-hidden style={{ aspectRatio: ratio, borderRadius: radius, background: '#f3f4f6', display: 'grid', placeItems: 'center' }}><ImageOff size={28} color='#9ca3af' /></div>
  return <img src={src} alt={item.name} loading='lazy' style={{ width: '100%', aspectRatio: ratio, objectFit: 'cover', borderRadius: radius, display: 'block', background: '#f3f4f6' }} />
}

export function CatalogueControls({ catalogue, ctx, brand, placeholder = 'Search products' }) {
  const [q, setQ] = useState(catalogue.search || '')
  const cats = catalogue.categories || []
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12, marginBottom: 20 }}>
      <form role='search' onSubmit={(e) => { e.preventDefault(); ctx.onSearch?.(q.trim()) }} style={{ display: 'flex', gap: 8, maxWidth: 520 }}>
        <label htmlFor='site-product-search' style={{ position: 'absolute', width: 1, height: 1, overflow: 'hidden', clip: 'rect(0 0 0 0)' }}>{placeholder}</label>
        <input id='site-product-search' type='search' value={q} onChange={(e) => setQ(e.target.value)} placeholder={placeholder}
          style={{ flex: 1, minHeight: 44, padding: '0 14px', borderRadius: btnRadius(), border: '1px solid #d1d5db', fontSize: 15 }} />
        <button type='submit' aria-label='Search' style={{ minWidth: 44, minHeight: 44, borderRadius: btnRadius(), border: 0, background: brand.primary, color: brand.onPrimary, display: 'grid', placeItems: 'center', cursor: 'pointer' }}><Search size={18} aria-hidden /></button>
      </form>
      {cats.length > 1 && (
        <div role='group' aria-label='Filter by category' style={{ display: 'flex', gap: 8, overflowX: 'auto', paddingBottom: 4 }}>
          {['', ...cats].map((c) => {
            const on = (catalogue.category || '') === c
            return (
              <button key={c || 'all'} type='button' aria-pressed={on} onClick={() => ctx.onCategory?.(c)}
                style={{ flex: 'none', minHeight: 36, padding: '0 14px', borderRadius: btnRadius(), cursor: 'pointer', fontSize: 14, border: `1px solid ${on ? brand.primary : '#d1d5db'}`, background: on ? brand.primary : '#fff', color: on ? brand.onPrimary : '#111827' }}>
                {c || 'All'}
              </button>
            )
          })}
        </div>
      )}
    </div>
  )
}

// Loading, error and empty states for every product presentation.
export function CatalogueState({ catalogue, ctx, emptyText = 'No products are available online yet.' }) {
  if (catalogue.loading) return <p role='status' style={{ color: '#6b7280' }}>Loading products…</p>
  if (catalogue.error) {
    return (
      <div role='alert' style={{ padding: 16, borderRadius: 12, background: '#fef2f2', color: '#991b1b' }}>
        Products could not be loaded. {ctx.onRetry && <button type='button' onClick={ctx.onRetry} style={{ marginLeft: 6, textDecoration: 'underline', background: 'none', border: 0, color: 'inherit', cursor: 'pointer' }}>Try again</button>}
      </div>
    )
  }
  if (!catalogue.items?.length) return <p style={{ color: '#6b7280' }}>{catalogue.search || catalogue.category ? 'No products match your search.' : emptyText}</p>
  return null
}

export function LoadMore({ catalogue, ctx }) {
  if (!catalogue.items?.length || catalogue.items.length >= (catalogue.total || 0) || !ctx.onLoadMore) return null
  return (
    <div style={{ textAlign: 'center', marginTop: 24 }}>
      <button type='button' onClick={ctx.onLoadMore} disabled={catalogue.loadingMore} style={{ minHeight: 44, padding: '0 22px', borderRadius: btnRadius(), border: '1px solid #d1d5db', background: '#fff', cursor: 'pointer', fontWeight: 600 }}>
        {catalogue.loadingMore ? 'Loading…' : `Show more (${catalogue.total - catalogue.items.length} more)`}
      </button>
    </div>
  )
}

export function ProductName({ item, ctx, style }) {
  if (ctx.productHref) {
    // inside a site's pages the path is site-relative: ctx.href adds the site's base and ctx.navigate keeps it in-app
    const to = ctx.productHref(item)
    const onClick = (e) => {
      if (!ctx.navigate || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
      e.preventDefault()
      ctx.navigate(to)
    }
    return <a href={ctx.href ? ctx.href(to) : to} onClick={onClick} style={{ color: 'inherit', textDecoration: 'none', ...style }}>{item.name}</a>
  }
  return <span style={style}>{item.name}</span>
}

export function CartButton({ ctx, brand, light }) {
  if (ctx.mode === 'preview' || !ctx.onOpenCart) return null
  return (
    <button type='button' onClick={ctx.onOpenCart} aria-label={`Cart, ${ctx.cartCount || 0} item${ctx.cartCount === 1 ? '' : 's'}`}
      style={{ position: 'relative', minWidth: 44, minHeight: 44, borderRadius: 999, border: `1px solid ${light ? '#ffffff66' : '#d1d5db'}`, background: 'transparent', color: light ? '#fff' : brand.primary, cursor: 'pointer', display: 'grid', placeItems: 'center' }}>
      <ShoppingCart size={20} aria-hidden />
      {ctx.cartCount > 0 && <span aria-hidden style={{ position: 'absolute', top: -4, right: -4, minWidth: 20, height: 20, borderRadius: 999, background: brand.accent, color: brand.onAccent, fontSize: 12, fontWeight: 700, display: 'grid', placeItems: 'center', padding: '0 5px' }}>{ctx.cartCount}</span>}
    </button>
  )
}

// ── Enquiries ──────────────────────────────────────────────────────────────────

const field = { width: '100%', minHeight: 44, padding: '10px 12px', borderRadius: radiusSm(10), border: '1px solid #d1d5db', fontSize: 15, boxSizing: 'border-box', fontFamily: 'inherit' }
const labelStyle = { display: 'block', fontWeight: 600, fontSize: 14, marginBottom: 6 }
const errStyle = { color: '#b91c1c', fontSize: 13, margin: '4px 0 0' }

export function EnquiryForm({ template, content, ctx, brand, defaultKind, title = 'Send us a message' }) {
  const kinds = enquiryKinds(template, content)
  const [form, setForm] = useState({ kind: defaultKind || kinds[0][0], name: '', email: '', phone: '', subject: '', message: '', preferredDate: '', preferredTime: '' })
  const [errors, setErrors] = useState({})
  const [state, setState] = useState({ status: 'idle', message: '' })
  if (!content.enquiries.enabled) return null
  const preview = ctx.mode === 'preview'
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }))
  const submit = async (e) => {
    e.preventDefault()
    if (preview || !ctx.onEnquiry) return
    const problems = enquiryProblems(form)
    setErrors(problems)
    if (Object.keys(problems).length) return
    setState({ status: 'sending', message: '' })
    try {
      await ctx.onEnquiry({ ...form, preferredDate: isAppointment(form.kind) ? form.preferredDate : '', preferredTime: isAppointment(form.kind) ? form.preferredTime : '' })
      setState({ status: 'sent', message: isAppointment(form.kind) ? 'Your appointment request was sent. The business will contact you to confirm a time.' : 'Your message was sent. The business will reply by phone or email.' })
      setForm((f) => ({ ...f, subject: '', message: '', preferredDate: '', preferredTime: '' }))
    } catch (err) {
      setState({ status: 'error', message: err?.message || 'Your message could not be sent. Please try again or call the business.' })
    }
  }
  const id = (k) => `enquiry-${k}`
  const describedBy = (k) => (errors[k] ? `${id(k)}-error` : undefined)
  return (
    <form onSubmit={submit} noValidate aria-labelledby='enquiry-title' style={{ background: '#fff', border: '1px solid #e5e7eb', borderRadius: radius(16), padding: 'clamp(16px, 3vw, 28px)' }}>
      <h3 id='enquiry-title' style={{ margin: '0 0 16px', fontSize: 20 }}>{title}</h3>
      {kinds.length > 1 && (
        <fieldset style={{ border: 0, padding: 0, margin: '0 0 14px' }}>
          <legend style={labelStyle}>What is this about?</legend>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
            {kinds.map(([k, label]) => (
              <label key={k} style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '8px 12px', borderRadius: 999, border: `1px solid ${form.kind === k ? brand.primary : '#d1d5db'}`, cursor: 'pointer', fontSize: 14 }}>
                <input type='radio' name='enquiry-kind' value={k} checked={form.kind === k} onChange={set('kind')} /> {label}
              </label>
            ))}
          </div>
        </fieldset>
      )}
      <div style={{ display: 'grid', gap: 14, gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 220px), 1fr))' }}>
        <div>
          <label htmlFor={id('name')} style={labelStyle}>Your name</label>
          <input id={id('name')} value={form.name} onChange={set('name')} autoComplete='name' maxLength={120} aria-invalid={!!errors.name} aria-describedby={describedBy('name')} style={field} />
          {errors.name && <p id={`${id('name')}-error`} style={errStyle}>{errors.name}</p>}
        </div>
        <div>
          <label htmlFor={id('email')} style={labelStyle}>Email</label>
          <input id={id('email')} type='email' value={form.email} onChange={set('email')} autoComplete='email' maxLength={200} aria-invalid={!!errors.email} aria-describedby={describedBy('email')} style={field} />
          {errors.email && <p id={`${id('email')}-error`} style={errStyle}>{errors.email}</p>}
        </div>
        <div>
          <label htmlFor={id('phone')} style={labelStyle}>Phone</label>
          <input id={id('phone')} type='tel' value={form.phone} onChange={set('phone')} autoComplete='tel' maxLength={30} aria-invalid={!!errors.phone} aria-describedby={describedBy('phone')} style={field} />
          {errors.phone && <p id={`${id('phone')}-error`} style={errStyle}>{errors.phone}</p>}
        </div>
      </div>
      {errors.contact && <p role='alert' style={errStyle}>{errors.contact}</p>}
      {isAppointment(form.kind) && (
        <div style={{ display: 'grid', gap: 14, gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 220px), 1fr))', marginTop: 14 }}>
          <div>
            <label htmlFor={id('preferredDate')} style={labelStyle}>Preferred date</label>
            <input id={id('preferredDate')} type='date' value={form.preferredDate} onChange={set('preferredDate')} aria-describedby={describedBy('preferredDate')} style={field} />
            {errors.preferredDate && <p id={`${id('preferredDate')}-error`} style={errStyle}>{errors.preferredDate}</p>}
          </div>
          <div>
            <label htmlFor={id('preferredTime')} style={labelStyle}>Preferred time</label>
            <select id={id('preferredTime')} value={form.preferredTime} onChange={set('preferredTime')} style={field}>
              <option value=''>Any time</option><option>Morning</option><option>Afternoon</option><option>Evening</option>
            </select>
          </div>
        </div>
      )}
      <div style={{ marginTop: 14 }}>
        <label htmlFor={id('subject')} style={labelStyle}>Subject <span style={{ fontWeight: 400, color: '#6b7280' }}>(optional)</span></label>
        <input id={id('subject')} value={form.subject} onChange={set('subject')} maxLength={200} style={field} />
      </div>
      <div style={{ marginTop: 14 }}>
        <label htmlFor={id('message')} style={labelStyle}>Message</label>
        <textarea id={id('message')} value={form.message} onChange={set('message')} rows={4} maxLength={4000} aria-invalid={!!errors.message} aria-describedby={describedBy('message')} style={{ ...field, resize: 'vertical' }} />
        {errors.message && <p id={`${id('message')}-error`} style={errStyle}>{errors.message}</p>}
      </div>
      <p style={{ fontSize: 12, color: '#6b7280', margin: '12px 0' }}>Please do not include medical records or card details. Your details go only to this business.</p>
      <button type='submit' disabled={preview || state.status === 'sending'} title={preview ? 'Sending is turned off in preview.' : undefined}
        style={{ minHeight: 46, padding: '0 24px', borderRadius: btnRadius(), border: 0, fontWeight: 700, fontSize: 15, cursor: preview ? 'not-allowed' : 'pointer', background: preview ? '#e5e7eb' : brand.primary, color: preview ? '#6b7280' : brand.onPrimary }}>
        {state.status === 'sending' ? 'Sending…' : isAppointment(form.kind) ? 'Request appointment' : 'Send'}
      </button>
      {preview && <p style={{ fontSize: 13, color: '#6b7280', margin: '8px 0 0' }}>Sending is turned off in preview.</p>}
      {state.status === 'sent' && <p role='status' style={{ margin: '12px 0 0', color: '#166534', fontWeight: 600 }}>{state.message}</p>}
      {state.status === 'error' && <p role='alert' style={{ margin: '12px 0 0', color: '#b91c1c' }}>{state.message}</p>}
    </form>
  )
}

export function Footer({ business, content, brand, dark }) {
  const year = new Date().getFullYear()
  return (
    <footer style={{ background: dark ? '#0b1220' : '#f9fafb', color: dark ? '#e5e7eb' : '#374151', padding: '32px 0', borderTop: `4px solid ${brand.primary}` }}>
      <div style={{ ...wrap, display: 'flex', flexWrap: 'wrap', gap: 16, justifyContent: 'space-between', alignItems: 'center', fontSize: 14 }}>
        <p style={{ margin: 0 }}>© {year} {business.name}</p>
        <p style={{ margin: 0 }}>Online orders are processed securely through CareFind{content.contact.email ? ` · ${content.contact.email}` : ''}</p>
      </div>
    </footer>
  )
}

export const srOnly = { position: 'absolute', width: 1, height: 1, overflow: 'hidden', clip: 'rect(0 0 0 0)', whiteSpace: 'nowrap' }

export function Logo({ content, business, size = 44, light }) {
  if (content.branding.logoUrl) return <img src={content.branding.logoUrl} alt={`${business.name} logo`} style={{ height: size, width: 'auto', maxWidth: size * 3, objectFit: 'contain', display: 'block' }} />
  return <span aria-hidden style={{ width: size, height: size, borderRadius: 12, display: 'grid', placeItems: 'center', fontWeight: 800, fontSize: size * 0.42, background: light ? '#ffffff22' : `${content.branding.primaryColor}1a`, color: light ? '#fff' : content.branding.primaryColor }}>{(business.name || '?').slice(0, 1).toUpperCase()}</span>
}
