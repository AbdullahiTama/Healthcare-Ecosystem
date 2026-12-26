// Manufacturers and importers: a corporate site. Dark header with section anchors, a full-bleed cover with the company
// statement, product ranges as large cards, capabilities, certifications as stated by the company, the distribution
// network, and the catalogue as a trade table (name, generic, category, price, availability) with quote and
// distributor enquiries alongside ordering.
import { Award, Factory, Truck } from 'lucide-react'
import {
  AddToCart, Address, Availability, CardList, CartButton, CatalogueControls, CatalogueState, ContactActions, EnquiryForm, Footer, LoadMore,
  Logo, ProductName, Promotions, SectionTitle, Tags, Testimonials, band, btnRadius, font, sectionPad, useBrand, wrap,
} from '../sections.jsx'
import { activePromotions, formatNaira } from '../content.js'

export default function ManufacturerTemplate({ content, business, catalogue, reviews, ctx }) {
  // Inside the shared site chrome (SiteRenderer) the template supplies only its body: no header, footer or <main>.
  const Main = ctx.embedded ? 'div' : 'main'
  const brand = useBrand(content)
  const promos = activePromotions(content.promotions)
  const cover = content.branding.coverUrl
  const anchors = [
    ['about', 'Company', true], ['ranges', 'Ranges', content.portfolio.length > 0], ['quality', 'Quality', content.certifications.length > 0],
    ['distribution', 'Distribution', content.distribution.regions.length > 0], ['catalogue', 'Catalogue', content.products.show], ['contact', 'Contact', true],
  ].filter((a) => a[2])
  return (
    <div style={{ fontFamily: font, color: '#0f172a', background: '#fff' }}>
      {!ctx.embedded && (
      <header style={{ background: brand.primary, color: brand.onPrimary }}>
        <div style={{ ...wrap, display: 'flex', alignItems: 'center', gap: 16, minHeight: 72, flexWrap: 'wrap' }}>
          <Logo content={content} business={business} size={42} light={brand.onPrimary === '#ffffff'} />
          <p style={{ margin: 0, fontWeight: 800, fontSize: 19, letterSpacing: '.02em', flex: 1, minWidth: 160 }}>{business.name}</p>
          <nav aria-label='Site' style={{ display: 'flex', gap: 18, fontSize: 14, textTransform: 'uppercase', letterSpacing: '.08em', overflowX: 'auto' }}>
            {anchors.map(([id, label]) => <a key={id} href={`#${id}`} style={{ color: 'inherit', textDecoration: 'none' }}>{label}</a>)}
          </nav>
          <CartButton ctx={ctx} brand={brand} light={brand.onPrimary === '#ffffff'} />
        </div>
      </header>
      )}

      <Main id={ctx.embedded ? undefined : 'site-main'}>
        <section aria-labelledby='hero-title' style={{ position: 'relative', minHeight: 'clamp(320px, 55vh, 560px)', display: 'grid', alignItems: 'end', color: '#fff',
          background: cover ? `#0f172a url("${cover}") center / cover no-repeat` : `linear-gradient(120deg, ${brand.primary}, #0f172a)` }}>
          <div aria-hidden style={{ position: 'absolute', inset: 0, background: 'linear-gradient(0deg, rgba(15,23,42,.85), rgba(15,23,42,.2))' }} />
          <div style={{ ...wrap, position: 'relative', padding: 'clamp(32px, 6vw, 64px) clamp(16px, 4vw, 32px)', width: '100%', boxSizing: 'border-box' }}>
            <h1 id='hero-title' style={{ margin: 0, fontSize: 'clamp(30px, 5.5vw, 56px)', lineHeight: 1.05, maxWidth: 820 }}>{content.about.headline || business.name}</h1>
            {content.about.tagline && <p style={{ fontSize: 'clamp(16px, 2vw, 20px)', maxWidth: 700, opacity: 0.92 }}>{content.about.tagline}</p>}
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, marginTop: 18 }}>
              <a href='#contact' style={{ minHeight: 46, padding: '0 22px', borderRadius: btnRadius(6), background: brand.accent, color: brand.onAccent, display: 'inline-flex', alignItems: 'center', fontWeight: 700, textDecoration: 'none' }}>Request a quote</a>
              <a href='#contact' style={{ minHeight: 46, padding: '0 22px', borderRadius: btnRadius(6), border: '2px solid #fff', color: '#fff', display: 'inline-flex', alignItems: 'center', fontWeight: 700, textDecoration: 'none' }}>Become a distributor</a>
            </div>
          </div>
        </section>

        <section id='about' aria-labelledby='about-title' style={sectionPad}>
          <div style={{ ...wrap, display: 'grid', gap: 32, gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 320px), 1fr))', alignItems: 'start' }}>
            <div>
              <SectionTitle id='about-title' eyebrow='Who we are' title={`About ${business.name}`} color={brand.accent} />
              {content.about.description && <p style={{ lineHeight: 1.75, color: '#334155', whiteSpace: 'pre-line' }}>{content.about.description}</p>}
            </div>
            <dl style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: 16, margin: 0 }}>
              {content.about.established && <Stat label='Established' value={content.about.established} brand={brand} />}
              {content.portfolio.length > 0 && <Stat label='Product ranges' value={content.portfolio.length} brand={brand} />}
              {content.distribution.regions.length > 0 && <Stat label='Regions served' value={content.distribution.regions.length} brand={brand} />}
              {catalogue.total > 0 && <Stat label='Products online' value={catalogue.total} brand={brand} />}
            </dl>
          </div>
        </section>

        {content.portfolio.length > 0 && (
          <section id='ranges' aria-labelledby='ranges-title' style={{ ...sectionPad, background: band('#f8fafc') }}>
            <div style={wrap}>
              <SectionTitle id='ranges-title' eyebrow='Portfolio' title='Our product ranges' color={brand.accent} />
              <CardList items={content.portfolio} columns={2} brand={brand} />
            </div>
          </section>
        )}

        {content.capabilities.length > 0 && (
          <section aria-labelledby='cap-title' style={sectionPad}>
            <div style={wrap}>
              <SectionTitle id='cap-title' eyebrow='What we do' title='Capabilities' color={brand.accent} />
              <CardList items={content.capabilities} brand={brand} icon={Factory} />
            </div>
          </section>
        )}

        {content.certifications.length > 0 && (
          <section id='quality' aria-labelledby='quality-title' style={{ ...sectionPad, background: brand.primary, color: brand.onPrimary }}>
            <div style={wrap}>
              <SectionTitle id='quality-title' eyebrow='Quality and compliance' title='Certifications and registrations' color={brand.accent}
                intro={null} />
              <ul role='list' style={{ listStyle: 'none', padding: 0, margin: 0, display: 'grid', gap: 14, gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 260px), 1fr))' }}>
                {content.certifications.map((c) => (
                  <li key={c.title} style={{ display: 'flex', gap: 12, padding: 16, borderRadius: 10, border: '1px solid currentColor', borderColor: `${brand.onPrimary}33` }}>
                    <Award size={22} aria-hidden style={{ flex: 'none' }} />
                    <div><p style={{ margin: 0, fontWeight: 700 }}>{c.title}</p>{c.description && <p style={{ margin: '4px 0 0', opacity: 0.85, fontSize: 14 }}>{c.description}</p>}</div>
                  </li>
                ))}
              </ul>
              <p style={{ fontSize: 13, opacity: 0.8, margin: '16px 0 0' }}>As stated by {business.name}. Confirm registrations with the issuing authority where required.</p>
            </div>
          </section>
        )}

        {content.distribution.regions.length > 0 && (
          <section id='distribution' aria-labelledby='dist-title' style={sectionPad}>
            <div style={wrap}>
              <SectionTitle id='dist-title' eyebrow='Reach' title='Distribution network' intro={content.distribution.note} color={brand.accent} />
              <div style={{ display: 'flex', gap: 12, alignItems: 'flex-start' }}>
                <Truck size={22} aria-hidden color={brand.primary} style={{ flex: 'none', marginTop: 4 }} />
                <Tags items={content.distribution.regions} brand={brand} />
              </div>
            </div>
          </section>
        )}

        {promos.length > 0 && <section aria-label='Trade offers' style={{ padding: '8px 0 32px' }}><div style={wrap}><Promotions items={promos} brand={brand} /></div></section>}

        {content.products.show && (
          <section id='catalogue' aria-labelledby='catalogue-title' style={{ ...sectionPad, background: band('#f8fafc') }}>
            <div style={wrap}>
              <SectionTitle id='catalogue-title' eyebrow='Catalogue' title={content.products.title || 'Product catalogue'} color={brand.accent}
                intro='Order online, or request a quote for trade volumes below.' />
              <CatalogueControls catalogue={catalogue} ctx={ctx} brand={brand} />
              <CatalogueState catalogue={catalogue} ctx={ctx} />
              {!catalogue.loading && !catalogue.error && catalogue.items?.length > 0 && (
                <div style={{ position: 'relative', overflowX: 'auto', border: '1px solid #e2e8f0', borderRadius: 10, background: '#fff' }}>
                  <table style={{ width: '100%', borderCollapse: 'collapse', minWidth: 640 }}>
                    <caption style={{ textAlign: 'left', padding: '10px 14px', color: '#475569', fontSize: 13 }}>{catalogue.total} product{catalogue.total === 1 ? '' : 's'}</caption>
                    <thead>
                      <tr style={{ background: '#f1f5f9', textAlign: 'left', fontSize: 13, textTransform: 'uppercase', letterSpacing: '.05em' }}>
                        <th scope='col' style={th}>Product</th><th scope='col' style={th}>Category</th><th scope='col' style={th}>Price</th><th scope='col' style={th}>Availability</th><th scope='col' style={th}><span style={{ position: 'absolute', width: 1, height: 1, overflow: 'hidden', clip: 'rect(0 0 0 0)' }}>Order</span></th>
                      </tr>
                    </thead>
                    <tbody>
                      {catalogue.items.map((item) => (
                        <tr key={item.listing_id} style={{ borderTop: '1px solid #e2e8f0' }}>
                          <th scope='row' style={{ ...td, fontWeight: 600 }}>
                            <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
                              {item.images?.[0] && <img src={item.images[0]} alt='' style={{ width: 44, height: 44, objectFit: 'cover', borderRadius: 6 }} />}
                              <span><ProductName item={item} ctx={ctx} />{item.generic_name && <span style={{ display: 'block', fontWeight: 400, fontSize: 13, color: '#64748b' }}>{item.generic_name}</span>}</span>
                            </div>
                          </th>
                          <td style={td}>{item.category || '—'}</td>
                          <td style={{ ...td, fontWeight: 700 }}>{formatNaira(item.price_kobo)}</td>
                          <td style={td}><Availability item={item} /></td>
                          <td style={td}><AddToCart item={item} ctx={ctx} brand={brand} compact /></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              <LoadMore catalogue={catalogue} ctx={ctx} />
            </div>
          </section>
        )}

        {(content.testimonials.length > 0 || (content.showReviews && reviews?.count > 0)) && (
          <section aria-labelledby='partners-title' style={sectionPad}>
            <div style={wrap}>
              <SectionTitle id='partners-title' title='What our partners say' />
              <Testimonials items={content.testimonials} reviews={reviews} showReviews={content.showReviews} brand={brand} />
            </div>
          </section>
        )}

        <section id='contact' aria-labelledby='contact-title' style={{ ...sectionPad, background: '#0f172a', color: '#e2e8f0' }}>
          <div style={{ ...wrap, display: 'grid', gap: 32, gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 320px), 1fr))' }}>
            <div>
              <SectionTitle id='contact-title' eyebrow='Trade enquiries' title='Work with us' color={brand.accent}
                intro='Quotes, distribution partnerships and product information.' />
              <Address contact={content.contact} />
              <div style={{ marginTop: 18 }}><ContactActions contact={content.contact} brand={brand} light /></div>
            </div>
            <div style={{ color: '#111827' }}><EnquiryForm template='manufacturer' content={content} ctx={ctx} brand={brand} defaultKind='quote' title='Send a trade enquiry' /></div>
          </div>
        </section>
      </Main>
      {!ctx.embedded && <Footer business={business} content={content} brand={brand} dark />}
    </div>
  )
}

const th = { padding: '10px 14px', fontWeight: 700, color: '#334155' }
const td = { padding: '10px 14px', verticalAlign: 'middle', textAlign: 'left' }

function Stat({ label, value, brand }) {
  return (
    <div style={{ padding: 18, borderRadius: 10, borderLeft: `4px solid ${brand.accent}`, background: '#f8fafc' }}>
      <dt style={{ fontSize: 13, color: '#64748b', textTransform: 'uppercase', letterSpacing: '.06em' }}>{label}</dt>
      <dd style={{ margin: '4px 0 0', fontSize: 28, fontWeight: 800 }}>{value}</dd>
    </div>
  )
}
