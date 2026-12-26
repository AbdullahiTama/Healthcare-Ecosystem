// Any other healthcare business: a simple stacked page (banner, about, services, products, offers, testimonials,
// contact). Also the fallback when a stored template key is unknown, so a site always renders.
import { CheckCircle2 } from 'lucide-react'
import {
  AddToCart, Address, Availability, CardList, CartButton, CatalogueControls, CatalogueState, ContactActions, EnquiryForm, Footer, HoursTable,
  LoadMore, Logo, OpenBadge, ProductImage, ProductName, Promotions, SectionTitle, Testimonials, font, sectionPad, useBrand, wrap, band, radius,
} from '../sections.jsx'
import { activePromotions, formatNaira } from '../content.js'

export default function GeneralTemplate({ content, business, catalogue, reviews, ctx, template = 'general' }) {
  // Inside the shared site chrome (SiteRenderer) the template supplies only its body: no header, footer or <main>.
  const Main = ctx.embedded ? 'div' : 'main'
  const brand = useBrand(content)
  const promos = activePromotions(content.promotions)
  // Template gallery choice: a full-colour banner when there is no cover photo.
  const brandHero = content.design.hero === 'brand' && !content.branding.coverUrl
  return (
    <div style={{ fontFamily: font, color: '#111827', background: '#fff' }}>
      {!ctx.embedded && (
      <header style={{ background: brand.primary, color: brand.onPrimary }}>
        <div style={{ ...wrap, display: 'flex', alignItems: 'center', gap: 12, minHeight: 64 }}>
          <Logo content={content} business={business} size={38} light={brand.onPrimary === '#ffffff'} />
          <p style={{ margin: 0, fontWeight: 800, fontSize: 18, flex: 1 }}>{business.name}</p>
          <CartButton ctx={ctx} brand={brand} light={brand.onPrimary === '#ffffff'} />
        </div>
      </header>
      )}
      <Main id={ctx.embedded ? undefined : 'site-main'}>
        <section aria-labelledby='hero-title' style={{ ...sectionPad, textAlign: 'center', background: content.branding.coverUrl ? `#111827 url("${content.branding.coverUrl}") center / cover` : brandHero ? brand.primary : `${brand.primary}0f`, color: content.branding.coverUrl ? '#fff' : brandHero ? brand.onPrimary : 'inherit', position: 'relative' }}>
          {content.branding.coverUrl && <div aria-hidden style={{ position: 'absolute', inset: 0, background: 'rgba(0,0,0,.45)' }} />}
          <div style={{ ...wrap, position: 'relative', maxWidth: 820 }}>
            <OpenBadge hours={content.hours} timeZone={ctx.timeZone} />
            <h1 id='hero-title' style={{ margin: '12px 0 0', fontSize: 'clamp(28px, 5vw, 46px)' }}>{content.about.headline || business.name}</h1>
            {content.about.tagline && <p style={{ fontSize: 18 }}>{content.about.tagline}</p>}
          </div>
        </section>
        {content.about.description && (
          <section aria-labelledby='about-title' style={sectionPad}>
            <div style={{ ...wrap, maxWidth: 820 }}>
              <SectionTitle id='about-title' title='About us' />
              <p style={{ lineHeight: 1.75, whiteSpace: 'pre-line', color: '#374151' }}>{content.about.description}</p>
            </div>
          </section>
        )}
        {content.services.length > 0 && (
          <section aria-labelledby='services-title' style={{ ...sectionPad, background: band() }}>
            <div style={wrap}><SectionTitle id='services-title' title='Services' /><CardList items={content.services} brand={brand} icon={CheckCircle2} /></div>
          </section>
        )}
        {promos.length > 0 && <section aria-label='Offers' style={{ padding: '24px 0' }}><div style={wrap}><Promotions items={promos} brand={brand} /></div></section>}
        {content.products.show && (
          <section id='shop' aria-labelledby='shop-title' style={sectionPad}>
            <div style={wrap}>
              <SectionTitle id='shop-title' title={content.products.title || 'Products'} />
              <CatalogueControls catalogue={catalogue} ctx={ctx} brand={brand} />
              <CatalogueState catalogue={catalogue} ctx={ctx} />
              {!catalogue.loading && !catalogue.error && catalogue.items?.length > 0 && (
                <ul role='list' style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: 16, gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 220px), 1fr))' }}>
                  {catalogue.items.map((item) => (
                    <li key={item.listing_id} style={{ border: '1px solid #e5e7eb', borderRadius: radius(12), padding: 12, display: 'flex', flexDirection: 'column', gap: 8 }}>
                      <ProductImage item={item} />
                      <h3 style={{ margin: 0, fontSize: 15 }}><ProductName item={item} ctx={ctx} /></h3>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}><strong>{formatNaira(item.price_kobo)}</strong><Availability item={item} /></div>
                      <AddToCart item={item} ctx={ctx} brand={brand} compact />
                    </li>
                  ))}
                </ul>
              )}
              <LoadMore catalogue={catalogue} ctx={ctx} />
            </div>
          </section>
        )}
        {(content.testimonials.length > 0 || (content.showReviews && reviews?.count > 0)) && (
          <section aria-labelledby='t-title' style={{ ...sectionPad, background: band() }}>
            <div style={wrap}><SectionTitle id='t-title' title='Testimonials' /><Testimonials items={content.testimonials} reviews={reviews} showReviews={content.showReviews} brand={brand} /></div>
          </section>
        )}
        <section id='contact' aria-labelledby='contact-title' style={sectionPad}>
          <div style={{ ...wrap, display: 'grid', gap: 28, gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 320px), 1fr))' }}>
            <div>
              <SectionTitle id='contact-title' title='Contact us' />
              <Address contact={content.contact} />
              <div style={{ margin: '18px 0' }}><ContactActions contact={content.contact} brand={brand} /></div>
              <HoursTable hours={content.hours} />
            </div>
            <EnquiryForm template={template} content={content} ctx={ctx} brand={brand} />
          </div>
        </section>
      </Main>
      {!ctx.embedded && <Footer business={business} content={content} brand={brand} />}
    </div>
  )
}
