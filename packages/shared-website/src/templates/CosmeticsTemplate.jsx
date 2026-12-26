// Cosmetics brands and beauty businesses: image-led. A centred minimal header, a full-height lookbook banner (rotating
// through the uploaded banners), collections as image tiles that filter the shop, bestsellers as large portrait cards,
// shop-by-concern chips, offers, a swipeable testimonial row and social links.
import { useEffect, useState } from 'react'
import { Sparkles, Globe } from 'lucide-react'
import {
  AddToCart, Address, Availability, CartButton, CatalogueControls, CatalogueState, ContactActions, EnquiryForm, Footer, LoadMore, Logo,
  ProductImage, ProductName, Promotions, SectionTitle, Testimonials, btnRadius, font, sectionPad, useBrand, wrap,
} from '../sections.jsx'
import { activePromotions, formatNaira } from '../content.js'

const SOCIAL_LABELS = { instagram: 'Instagram', facebook: 'Facebook', tiktok: 'TikTok', x: 'X', youtube: 'YouTube' }

export default function CosmeticsTemplate({ content, business, catalogue, reviews, ctx }) {
  // Inside the shared site chrome (SiteRenderer) the template supplies only its body: no header, footer or <main>.
  const Main = ctx.embedded ? 'div' : 'main'
  const brand = useBrand(content)
  const promos = activePromotions(content.promotions)
  const slides = content.branding.banners.length ? content.branding.banners : content.branding.coverUrl ? [{ imageUrl: content.branding.coverUrl }] : []
  const [slide, setSlide] = useState(0)
  const [paused, setPaused] = useState(false)
  useEffect(() => {
    const reduce = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    if (slides.length < 2 || paused || reduce) return undefined
    const t = setInterval(() => setSlide((s) => (s + 1) % slides.length), 6000)
    return () => clearInterval(t)
  }, [slides.length, paused])
  const current = slides[slide % Math.max(slides.length, 1)]
  const socials = Object.entries(content.social).filter(([, url]) => url)
  const goShop = (category) => {
    ctx.onCategory?.(category || '')
    if (typeof document !== 'undefined') document.getElementById('shop')?.scrollIntoView?.({ behavior: 'smooth' })
  }

  return (
    <div style={{ fontFamily: "var(--site-font, 'Georgia', 'Times New Roman', serif)", color: '#1f2937', background: '#fffaf7' }}>
      {!ctx.embedded && (
      <header style={{ borderBottom: '1px solid #f1e4dc', background: '#fffaf7' }}>
        <div style={{ ...wrap, display: 'grid', gridTemplateColumns: '1fr auto 1fr', alignItems: 'center', minHeight: 76, gap: 12 }}>
          <nav aria-label='Site' style={{ display: 'flex', gap: 16, fontFamily: font, fontSize: 14, overflowX: 'auto' }}>
            {content.products.show && <a href='#shop' style={{ color: 'inherit' }}>Shop</a>}
            {content.collections.length > 0 && <a href='#collections' style={{ color: 'inherit' }}>Collections</a>}
            <a href='#contact' style={{ color: 'inherit' }}>Contact</a>
          </nav>
          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
            <Logo content={content} business={business} size={44} />
            {!content.branding.logoUrl && <p style={{ margin: '4px 0 0', fontSize: 20, letterSpacing: '.18em', textTransform: 'uppercase' }}>{business.name}</p>}
          </div>
          <div style={{ justifySelf: 'end' }}><CartButton ctx={ctx} brand={brand} /></div>
        </div>
      </header>
      )}

      <Main id={ctx.embedded ? undefined : 'site-main'}>
        <section aria-labelledby='hero-title' aria-roledescription={slides.length > 1 ? 'carousel' : undefined}
          onMouseEnter={() => setPaused(true)} onMouseLeave={() => setPaused(false)} onFocus={() => setPaused(true)} onBlur={() => setPaused(false)}
          style={{ position: 'relative', minHeight: 'clamp(380px, 78vh, 720px)', display: 'grid', placeItems: 'center', textAlign: 'center', color: current ? '#fff' : '#1f2937',
            background: current ? `#1f2937 url("${current.imageUrl}") center / cover no-repeat` : `radial-gradient(circle at 30% 20%, ${brand.accent}33, transparent 50%), radial-gradient(circle at 70% 80%, ${brand.primary}33, transparent 55%), #fffaf7`, transition: 'background-image .6s' }}>
          {current && <div aria-hidden style={{ position: 'absolute', inset: 0, background: 'rgba(0,0,0,.35)' }} />}
          <div style={{ position: 'relative', padding: '0 20px', maxWidth: 760 }}>
            <h1 id='hero-title' style={{ margin: 0, fontWeight: 400, fontSize: 'clamp(34px, 6.5vw, 68px)', lineHeight: 1.05 }}>{current?.title || content.about.headline || business.name}</h1>
            {(current?.subtitle || content.about.tagline) && <p style={{ fontFamily: font, fontSize: 'clamp(16px, 2vw, 20px)', margin: '16px 0 0' }}>{current?.subtitle || content.about.tagline}</p>}
            {content.products.show && <button type='button' onClick={() => goShop('')} style={{ marginTop: 26, minHeight: 50, padding: '0 34px', borderRadius: btnRadius(0), border: 0, background: brand.primary, color: brand.onPrimary, fontFamily: font, fontWeight: 700, letterSpacing: '.12em', textTransform: 'uppercase', cursor: 'pointer' }}>Shop now</button>}
          </div>
          {slides.length > 1 && (
            <div role='group' aria-label='Choose banner' style={{ position: 'absolute', bottom: 18, display: 'flex', gap: 8 }}>
              {slides.map((s, i) => (
                <button key={s.imageUrl} type='button' aria-label={`Banner ${i + 1} of ${slides.length}`} aria-current={i === slide} onClick={() => setSlide(i)}
                  style={{ width: 28, height: 28, borderRadius: 999, border: 0, background: 'transparent', cursor: 'pointer', display: 'grid', placeItems: 'center' }}>
                  <span aria-hidden style={{ width: 10, height: 10, borderRadius: 999, background: i === slide ? '#fff' : '#ffffff88' }} />
                </button>
              ))}
            </div>
          )}
        </section>

        {content.about.description && (
          <section aria-label='Our story' style={{ ...sectionPad, textAlign: 'center' }}>
            <div style={{ ...wrap, maxWidth: 760 }}>
              <Sparkles size={26} aria-hidden color={brand.accent} />
              <p style={{ fontSize: 'clamp(18px, 2.4vw, 24px)', lineHeight: 1.6, margin: '12px 0 0', whiteSpace: 'pre-line' }}>{content.about.description}</p>
            </div>
          </section>
        )}

        {content.collections.length > 0 && (
          <section id='collections' aria-labelledby='collections-title' style={{ paddingBottom: 'clamp(40px, 7vw, 72px)' }}>
            <div style={wrap}>
              <SectionTitle id='collections-title' title='Collections' align='center' />
              <ul role='list' style={{ listStyle: 'none', padding: 0, margin: 0, display: 'grid', gap: 14, gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 240px), 1fr))' }}>
                {content.collections.map((c) => (
                  <li key={c.title}>
                    <button type='button' onClick={() => goShop(c.category)} aria-label={`Shop the ${c.title} collection`}
                      style={{ position: 'relative', display: 'block', width: '100%', aspectRatio: '3/4', border: 0, padding: 0, cursor: 'pointer', overflow: 'hidden',
                        background: c.imageUrl ? `#e5e7eb url("${c.imageUrl}") center / cover` : `${brand.primary}22` }}>
                      <span style={{ position: 'absolute', left: 0, right: 0, bottom: 0, padding: '28px 16px 16px', background: 'linear-gradient(0deg, rgba(0,0,0,.6), transparent)', color: '#fff', textAlign: 'left' }}>
                        <span style={{ display: 'block', fontSize: 22 }}>{c.title}</span>
                        {c.description && <span style={{ display: 'block', fontFamily: font, fontSize: 14, opacity: 0.9 }}>{c.description}</span>}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          </section>
        )}

        {promos.length > 0 && <section aria-label='Offers' style={{ paddingBottom: 32 }}><div style={wrap}><Promotions items={promos} brand={brand} /></div></section>}

        {content.products.show && (
          <section id='shop' aria-labelledby='shop-title' style={{ ...sectionPad, background: '#fff', fontFamily: font }}>
            <div style={wrap}>
              <SectionTitle id='shop-title' title={content.products.title || 'Bestsellers'} align='center' />
              {content.concerns.length > 0 && (
                <div role='group' aria-label='Shop by concern' style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'center', gap: 8, marginBottom: 18 }}>
                  {content.concerns.map((c) => (
                    <button key={c} type='button' onClick={() => ctx.onSearch?.(c)} aria-pressed={catalogue.search === c}
                      style={{ minHeight: 38, padding: '0 16px', borderRadius: btnRadius(), border: `1px solid ${brand.primary}55`, background: catalogue.search === c ? brand.primary : 'transparent', color: catalogue.search === c ? brand.onPrimary : '#1f2937', cursor: 'pointer' }}>{c}</button>
                  ))}
                </div>
              )}
              <CatalogueControls catalogue={catalogue} ctx={ctx} brand={brand} />
              <CatalogueState catalogue={catalogue} ctx={ctx} />
              {!catalogue.loading && !catalogue.error && catalogue.items?.length > 0 && (
                <ul role='list' style={{ listStyle: 'none', padding: 0, margin: 0, display: 'grid', gap: 28, gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 260px), 1fr))' }}>
                  {catalogue.items.map((item) => (
                    <li key={item.listing_id} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                      <ProductImage item={item} ratio='4/5' radius={0} />
                      <h3 style={{ margin: 0, fontFamily: "'Georgia', serif", fontWeight: 400, fontSize: 20 }}><ProductName item={item} ctx={ctx} /></h3>
                      {item.description && <p style={{ margin: 0, color: '#6b7280', fontSize: 14, lineHeight: 1.5, display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>{item.description}</p>}
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}><strong style={{ fontSize: 17 }}>{formatNaira(item.price_kobo)}</strong><Availability item={item} /></div>
                      <AddToCart item={item} ctx={ctx} brand={brand} />
                    </li>
                  ))}
                </ul>
              )}
              <LoadMore catalogue={catalogue} ctx={ctx} />
            </div>
          </section>
        )}

        {(content.testimonials.length > 0 || (content.showReviews && reviews?.count > 0)) && (
          <section aria-labelledby='love-title' style={sectionPad}>
            <div style={wrap}>
              <SectionTitle id='love-title' title='Loved by our customers' align='center' />
              <div style={{ fontFamily: font }}><Testimonials items={content.testimonials} reviews={reviews} showReviews={content.showReviews} brand={brand} scroll /></div>
            </div>
          </section>
        )}

        <section id='contact' aria-labelledby='contact-title' style={{ ...sectionPad, background: '#fff', fontFamily: font }}>
          <div style={{ ...wrap, display: 'grid', gap: 32, gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 320px), 1fr))' }}>
            <div>
              <SectionTitle id='contact-title' title='Say hello' />
              <Address contact={content.contact} />
              <div style={{ margin: '18px 0' }}><ContactActions contact={content.contact} brand={brand} /></div>
              {socials.length > 0 && (
                <ul role='list' aria-label='Follow us' style={{ listStyle: 'none', padding: 0, margin: 0, display: 'flex', flexWrap: 'wrap', gap: 12 }}>
                  {socials.map(([k, url]) => (
                    <li key={k}><a href={url} target='_blank' rel='noopener noreferrer' style={{ display: 'inline-flex', gap: 6, alignItems: 'center', color: brand.primary }}><Globe size={16} aria-hidden /> {SOCIAL_LABELS[k]}</a></li>
                  ))}
                </ul>
              )}
            </div>
            <EnquiryForm template='cosmetics' content={content} ctx={ctx} brand={brand} title='Ask us anything' />
          </div>
        </section>
      </Main>
      {!ctx.embedded && <Footer business={business} content={content} brand={brand} />}
    </div>
  )
}
