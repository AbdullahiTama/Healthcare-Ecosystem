// Hospitals and healthcare facilities: the emergency line pinned above everything, an appointment call to action in
// the header, departments and specialties, the care team, insurance/HMOs accepted, facilities, an appointment request
// form, and the hospital pharmacy as a compact list (only when the facility sells online).
import { Siren, Stethoscope, Building2 } from 'lucide-react'
import { AddToCart, Address, Availability, CardList, CartButton, CatalogueControls, CatalogueState, ContactActions, EnquiryForm, Footer, HoursTable, LoadMore, Logo, OpenBadge, ProductImage, ProductName, Promotions, SectionTitle, Tags, Testimonials, font, sectionPad, useBrand, wrap, band, btnRadius, radius, pageWrap } from '../sections.jsx'
import { activePromotions, formatNaira, telHref } from '../content.js'

export default function HospitalTemplate({ content, business, catalogue, reviews, ctx }) {
  // Inside the shared site chrome (SiteRenderer) the template supplies only its body: no header, footer or <main>.
  const Main = ctx.embedded ? 'div' : 'main'
  const brand = useBrand(content)
  const promos = activePromotions(content.promotions)
  const emergency = content.emergency.phone
  const shop = content.products.show && (ctx.mode === 'preview' || catalogue.loading || catalogue.items?.length > 0 || catalogue.search || catalogue.category)
  // Template gallery choices: a full-colour header and/or banner instead of the light ones.
  const brandHeader = content.design.header === 'brand'
  const brandHero = content.design.hero === 'brand'
  const lightOnBrand = brand.onPrimary === '#ffffff'
  return (
    <div style={{ fontFamily: font, color: '#0f172a', background: '#fff' }}>
      {emergency && !ctx.embedded && (
        <div role='region' aria-label='Emergency' style={{ background: '#b91c1c', color: '#fff' }}>
          <div style={{ ...wrap, display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center', justifyContent: 'center', minHeight: 44, fontWeight: 600 }}>
            <Siren size={18} aria-hidden /> <span>Emergency? Call</span>
            <a href={telHref(emergency)} style={{ color: '#fff', fontSize: 18, fontWeight: 800 }}>{emergency}</a>
            {content.emergency.note && <span style={{ fontWeight: 400, opacity: 0.95 }}>· {content.emergency.note}</span>}
          </div>
        </div>
      )}
      {!ctx.embedded && (
      <header style={{ borderBottom: '1px solid #e2e8f0', background: brandHeader ? brand.primary : '#fff', color: brandHeader ? brand.onPrimary : undefined }}>
        <div style={{ ...wrap, display: 'flex', alignItems: 'center', gap: 14, minHeight: 72, flexWrap: 'wrap' }}>
          <Logo content={content} business={business} size={46} light={brandHeader && lightOnBrand} />
          <div style={{ flex: 1, minWidth: 180 }}>
            <p style={{ margin: 0, fontWeight: 800, fontSize: 19 }}>{business.name}</p>
            {[business.city, business.state].filter(Boolean).length > 0 && <p style={{ margin: 0, fontSize: 13, color: brandHeader ? 'inherit' : '#64748b' }}>{[business.city, business.state].filter(Boolean).join(', ')}</p>}
          </div>
          <nav aria-label='Site' style={{ display: 'flex', gap: 16, fontSize: 15, overflowX: 'auto' }}>
            {content.departments.length > 0 && <a href='#departments' style={{ color: 'inherit' }}>Departments</a>}
            {content.team.length > 0 && <a href='#team' style={{ color: 'inherit' }}>Our team</a>}
            {shop && <a href='#pharmacy' style={{ color: 'inherit' }}>Pharmacy</a>}
          </nav>
          {content.enquiries.enabled && <a href='#appointments' style={{ minHeight: 44, padding: '0 18px', borderRadius: btnRadius(8), background: brandHeader ? brand.accent : brand.primary, color: brandHeader ? brand.onAccent : brand.onPrimary, display: 'inline-flex', alignItems: 'center', fontWeight: 700, textDecoration: 'none' }}>Request an appointment</a>}
          <CartButton ctx={ctx} brand={brand} light={brandHeader && lightOnBrand} />
        </div>
      </header>
      )}

      <Main id={ctx.embedded ? undefined : 'site-main'}>
        <section aria-labelledby='hero-title' style={{ background: brandHero ? brand.primary : '#f1f5f9', color: brandHero ? brand.onPrimary : undefined }}>
          <div style={{ ...pageWrap, display: 'grid', gap: 32, gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 360px), 1fr))', alignItems: 'center' }}>
            <div>
              <OpenBadge hours={content.hours} timeZone={ctx.timeZone} />
              <h1 id='hero-title' style={{ margin: '12px 0 0', fontSize: 'clamp(28px, 4.6vw, 46px)', lineHeight: 1.1 }}>{content.about.headline || business.name}</h1>
              {content.about.tagline && <p style={{ fontSize: 18, color: brandHero ? 'inherit' : '#334155' }}>{content.about.tagline}</p>}
              {content.about.description && <p style={{ lineHeight: 1.7, color: brandHero ? 'inherit' : '#475569', whiteSpace: 'pre-line' }}>{content.about.description}</p>}
              <div style={{ marginTop: 18 }}><ContactActions contact={content.contact} brand={brand} inverse={brandHero} /></div>
            </div>
            {content.branding.coverUrl
              ? <img src={content.branding.coverUrl} alt='' style={{ width: '100%', aspectRatio: '4/3', objectFit: 'cover', borderRadius: radius(20) }} />
              : <div aria-hidden style={{ aspectRatio: '4/3', borderRadius: radius(20), background: brandHero ? `${brand.onPrimary}1f` : `linear-gradient(135deg, ${brand.primary}, ${brand.primary}99)`, display: 'grid', placeItems: 'center' }}><Stethoscope size={88} color={brand.onPrimary} /></div>}
          </div>
        </section>

        {content.departments.length > 0 && (
          <section id='departments' aria-labelledby='dept-title' style={sectionPad}>
            <div style={wrap}>
              <SectionTitle id='dept-title' eyebrow='Care we provide' title='Departments and specialties' color={brand.primary} />
              <CardList items={content.departments} brand={brand} icon={Stethoscope} />
            </div>
          </section>
        )}

        {content.team.length > 0 && (
          <section id='team' aria-labelledby='team-title' style={{ ...sectionPad, background: band('#f8fafc') }}>
            <div style={wrap}>
              <SectionTitle id='team-title' title='Our care team' color={brand.primary} />
              <ul role='list' style={{ listStyle: 'none', padding: 0, margin: 0, display: 'grid', gap: 18, gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 200px), 1fr))' }}>
                {content.team.map((m) => (
                  <li key={m.name} style={{ textAlign: 'center' }}>
                    {m.imageUrl
                      ? <img src={m.imageUrl} alt={m.name} loading='lazy' style={{ width: 120, height: 120, borderRadius: '50%', objectFit: 'cover' }} />
                      : <span aria-hidden style={{ width: 120, height: 120, borderRadius: '50%', display: 'inline-grid', placeItems: 'center', background: `${brand.primary}1a`, color: brand.primary, fontSize: 40, fontWeight: 800 }}>{m.name.slice(0, 1)}</span>}
                    <p style={{ margin: '10px 0 0', fontWeight: 700 }}>{m.name}</p>
                    {m.role && <p style={{ margin: '2px 0 0', color: '#64748b', fontSize: 14 }}>{m.role}</p>}
                  </li>
                ))}
              </ul>
            </div>
          </section>
        )}

        {(content.insurance.length > 0 || content.facilities.length > 0) && (
          <section aria-labelledby='access-title' style={sectionPad}>
            <div style={{ ...wrap, display: 'grid', gap: 32, gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 320px), 1fr))' }}>
              {content.insurance.length > 0 && (
                <div>
                  <SectionTitle id='access-title' title='Insurance and HMOs accepted' intro='Please confirm your plan with us before your visit.' />
                  <Tags items={content.insurance} brand={brand} />
                </div>
              )}
              {content.facilities.length > 0 && (
                <div>
                  <h2 style={{ display: 'flex', gap: 8, alignItems: 'center', margin: '0 0 20px', fontSize: 'clamp(22px, 3.2vw, 32px)' }}><Building2 size={26} aria-hidden color={brand.primary} /> Facilities</h2>
                  <Tags items={content.facilities} brand={brand} />
                </div>
              )}
            </div>
          </section>
        )}

        {promos.length > 0 && <section aria-label='Announcements' style={{ padding: '8px 0 32px' }}><div style={wrap}><Promotions items={promos} brand={brand} /></div></section>}

        <section id='appointments' aria-labelledby='appt-title' style={{ ...sectionPad, background: `${brand.primary}0d` }}>
          <div style={{ ...wrap, display: 'grid', gap: 32, gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 320px), 1fr))', alignItems: 'start' }}>
            <div>
              <SectionTitle id='appt-title' title='Appointments and enquiries' color={brand.primary}
                intro='Send a request and our front desk will contact you to confirm. This is not for emergencies.' />
              <Address contact={content.contact} />
              <div style={{ marginTop: 18 }}><HoursTable hours={content.hours} /></div>
            </div>
            <EnquiryForm template='hospital' content={content} ctx={ctx} brand={brand} defaultKind='appointment' title='Request an appointment' />
          </div>
        </section>

        {shop && (
          <section id='pharmacy' aria-labelledby='pharmacy-title' style={sectionPad}>
            <div style={wrap}>
              <SectionTitle id='pharmacy-title' title={content.products.title || 'Hospital pharmacy'} color={brand.primary}
                intro='Over-the-counter products for collection or delivery. Prescription medicines are dispensed on site.' />
              <CatalogueControls catalogue={catalogue} ctx={ctx} brand={brand} />
              <CatalogueState catalogue={catalogue} ctx={ctx} />
              {!catalogue.loading && !catalogue.error && catalogue.items?.length > 0 && (
                <ul role='list' style={{ listStyle: 'none', padding: 0, margin: 0, display: 'grid', gap: 10, gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 420px), 1fr))' }}>
                  {catalogue.items.map((item) => (
                    <li key={item.listing_id} style={{ display: 'grid', gridTemplateColumns: '72px 1fr', gap: 12, padding: 12, border: '1px solid #e2e8f0', borderRadius: radius(12), alignItems: 'center' }}>
                      <ProductImage item={item} radius={8} />
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                          <h3 style={{ margin: 0, fontSize: 15 }}><ProductName item={item} ctx={ctx} /></h3>
                          <strong>{formatNaira(item.price_kobo)}</strong>
                        </div>
                        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                          <Availability item={item} />
                          <AddToCart item={item} ctx={ctx} brand={brand} compact />
                        </div>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
              <LoadMore catalogue={catalogue} ctx={ctx} />
            </div>
          </section>
        )}

        {(content.testimonials.length > 0 || (content.showReviews && reviews?.count > 0)) && (
          <section aria-labelledby='stories-title' style={{ ...sectionPad, background: band('#f8fafc') }}>
            <div style={wrap}>
              <SectionTitle id='stories-title' title='Patient experiences' />
              <Testimonials items={content.testimonials} reviews={reviews} showReviews={content.showReviews} brand={brand} />
            </div>
          </section>
        )}
      </Main>
      {!ctx.embedded && <Footer business={business} content={content} brand={brand} />}
    </div>
  )
}
