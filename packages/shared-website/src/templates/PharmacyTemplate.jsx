// Community pharmacy: open-now status and quick contact up front, hours beside the banner, services as a strip, then
// the shop as a compact product grid with search and categories, health tips, reviews and directions.
import { HeartPulse, Lightbulb } from 'lucide-react'
import { Address, AddToCart, Availability, CardList, CartButton, CatalogueControls, CatalogueState, ContactActions, EnquiryForm, Footer, HoursTable, LoadMore, Logo, OpenBadge, ProductImage, ProductName, Promotions, SectionTitle, Testimonials, font, sectionPad, useBrand, wrap, band, radius, radiusSm, pageWrap } from '../sections.jsx'
import { activePromotions, formatNaira } from '../content.js'

export default function PharmacyTemplate({ content, business, catalogue, reviews, ctx }) {
  // Inside the shared site chrome (SiteRenderer) the template supplies only its body: no header, footer or <main>.
  const Main = ctx.embedded ? 'div' : 'main'
  const brand = useBrand(content)
  const promos = activePromotions(content.promotions)
  const showShop = content.products.show
  // Template gallery choices: a full-colour header and/or banner instead of the light ones.
  const brandHeader = content.design.header === 'brand'
  const brandHero = content.design.hero === 'brand'
  const lightOnBrand = brand.onPrimary === '#ffffff'
  return (
    <div style={{ fontFamily: font, color: '#111827', background: '#fff' }}>
      {!ctx.embedded && (
      <header style={{ position: 'sticky', top: 0, zIndex: 5, background: brandHeader ? brand.primary : '#ffffffee', color: brandHeader ? brand.onPrimary : undefined, backdropFilter: 'blur(6px)', borderBottom: '1px solid #e5e7eb' }}>
        <div style={{ ...wrap, display: 'flex', alignItems: 'center', gap: 12, minHeight: 68, flexWrap: 'wrap' }}>
          <Logo content={content} business={business} size={40} light={brandHeader && lightOnBrand} />
          <div style={{ flex: 1, minWidth: 160 }}>
            <p style={{ margin: 0, fontWeight: 800, fontSize: 18 }}>{business.name}</p>
            <OpenBadge hours={content.hours} timeZone={ctx.timeZone} />
          </div>
          <nav aria-label='Site' style={{ display: 'flex', gap: 16, fontSize: 15, overflowX: 'auto' }}>
            {showShop && <a href='#shop' style={{ color: 'inherit' }}>Shop</a>}
            {content.services.length > 0 && <a href='#services' style={{ color: 'inherit' }}>Services</a>}
            <a href='#visit' style={{ color: 'inherit' }}>Visit us</a>
          </nav>
          <CartButton ctx={ctx} brand={brand} light={brandHeader && lightOnBrand} />
        </div>
      </header>
      )}

      <Main id={ctx.embedded ? undefined : 'site-main'}>
        <section aria-labelledby='hero-title' style={{ background: brandHero ? brand.primary : `linear-gradient(135deg, ${brand.primary}14, #ffffff 60%)`, color: brandHero ? brand.onPrimary : undefined }}>
          <div style={{ ...pageWrap, display: 'grid', gap: 28, gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 340px), 1fr))', alignItems: 'center' }}>
            <div>
              <h1 id='hero-title' style={{ margin: 0, fontSize: 'clamp(30px, 5vw, 48px)', lineHeight: 1.1 }}>{content.about.headline || business.name}</h1>
              {content.about.tagline && <p style={{ fontSize: 19, color: brandHero ? 'inherit' : '#374151', margin: '14px 0 0' }}>{content.about.tagline}</p>}
              {content.about.description && <p style={{ lineHeight: 1.7, color: brandHero ? 'inherit' : '#4b5563' }}>{content.about.description}</p>}
              <div style={{ marginTop: 20 }}><ContactActions contact={content.contact} brand={brand} inverse={brandHero} /></div>
            </div>
            <div style={{ background: '#fff', color: '#111827', borderRadius: radius(18), padding: 22, boxShadow: '0 10px 30px rgba(0,0,0,.08)', border: '1px solid #e5e7eb' }}>
              {content.branding.coverUrl && <img src={content.branding.coverUrl} alt='' style={{ width: '100%', aspectRatio: '16/9', objectFit: 'cover', borderRadius: radiusSm(12), marginBottom: 16 }} />}
              <h2 style={{ margin: '0 0 8px', fontSize: 18 }}>Opening hours</h2>
              <HoursTable hours={content.hours} compact />
            </div>
          </div>
        </section>

        {promos.length > 0 && (
          <section aria-label='Offers' style={{ padding: '24px 0' }}><div style={wrap}><Promotions items={promos} brand={brand} /></div></section>
        )}

        {content.services.length > 0 && (
          <section id='services' aria-labelledby='services-title' style={{ ...sectionPad, background: band() }}>
            <div style={wrap}>
              <SectionTitle id='services-title' eyebrow='In store' title='Our services' color={brand.primary} />
              <CardList items={content.services} brand={brand} icon={HeartPulse} />
            </div>
          </section>
        )}

        {showShop && (
          <section id='shop' aria-labelledby='shop-title' style={sectionPad}>
            <div style={wrap}>
              <SectionTitle id='shop-title' eyebrow='Order online' title={content.products.title || 'Shop our pharmacy'} color={brand.primary}
                intro='Prices and stock come straight from our shelves. Prescription medicines are dispensed in store only.' />
              <CatalogueControls catalogue={catalogue} ctx={ctx} brand={brand} placeholder='Search medicines and products' />
              <CatalogueState catalogue={catalogue} ctx={ctx} />
              {!catalogue.loading && !catalogue.error && catalogue.items?.length > 0 && (
                <ul role='list' style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: 16, gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 200px), 1fr))' }}>
                  {catalogue.items.map((item) => (
                    <li key={item.listing_id} style={{ border: '1px solid #e5e7eb', borderRadius: radius(14), padding: 12, display: 'flex', flexDirection: 'column', gap: 8 }}>
                      <ProductImage item={item} />
                      <h3 style={{ margin: 0, fontSize: 15, lineHeight: 1.35 }}><ProductName item={item} ctx={ctx} /></h3>
                      {item.generic_name && <p style={{ margin: 0, fontSize: 13, color: '#6b7280' }}>{item.generic_name}</p>}
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6, marginTop: 'auto' }}>
                        <strong>{formatNaira(item.price_kobo)}</strong><Availability item={item} />
                      </div>
                      <AddToCart item={item} ctx={ctx} brand={brand} compact />
                    </li>
                  ))}
                </ul>
              )}
              <LoadMore catalogue={catalogue} ctx={ctx} />
            </div>
          </section>
        )}

        {content.health_tips.length > 0 && (
          <section aria-labelledby='tips-title' style={{ ...sectionPad, background: `${brand.primary}0a` }}>
            <div style={wrap}>
              <SectionTitle id='tips-title' eyebrow='From our pharmacists' title='Health tips' color={brand.primary}
                intro='General information only. Speak to a pharmacist or doctor about your own health.' />
              <CardList items={content.health_tips.map((t) => ({ title: t.title, description: t.body }))} brand={brand} icon={Lightbulb} />
            </div>
          </section>
        )}

        {(content.testimonials.length > 0 || (content.showReviews && reviews?.count > 0)) && (
          <section aria-labelledby='reviews-title' style={sectionPad}>
            <div style={wrap}>
              <SectionTitle id='reviews-title' title='What our customers say' />
              <Testimonials items={content.testimonials} reviews={reviews} showReviews={content.showReviews} brand={brand} />
            </div>
          </section>
        )}

        <section id='visit' aria-labelledby='visit-title' style={{ ...sectionPad, background: band() }}>
          <div style={{ ...wrap, display: 'grid', gap: 28, gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 320px), 1fr))' }}>
            <div>
              <SectionTitle id='visit-title' title='Visit or contact us' />
              <Address contact={content.contact} />
              <div style={{ margin: '18px 0' }}><ContactActions contact={content.contact} brand={brand} /></div>
              <HoursTable hours={content.hours} />
            </div>
            <EnquiryForm template='pharmacy' content={content} ctx={ctx} brand={brand} title='Ask a pharmacist' />
          </div>
        </section>
      </Main>
      {!ctx.embedded && <Footer business={business} content={content} brand={brand} />}
    </div>
  )
}
