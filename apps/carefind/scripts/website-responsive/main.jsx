// The responsive-audit harness: every template design rendered by the real SiteRenderer / ShopView / ProductView with
// deliberately awkward content (a long business name, long product names, every section type, every suggested page),
// so audit-website-responsive.mjs measures worst cases rather than tidy demo data. Nothing here is shipped.
import { useEffect, useMemo, useState } from 'react'
import { createRoot } from 'react-dom/client'
import {
  SiteRenderer, ShopView, ProductView, WEBSITE_DESIGNS, applyDesign, starterContent, startPages, SUGGESTED_PAGES, newSection,
  applyCatalogueQuery, parseCatalogueQuery, productPathSegment, TEMPLATE_SECTIONS, resolvePage, normalizeContent, siteBrand,
} from '@care-ecosystem/shared-website'

const NAMES = ['Paracetamol 500mg Caplets (Pack of 96) — Extra Strength Formula', 'Vitamin C 1000mg', 'Zinc 50mg', 'Digital Thermometer', 'Hand Sanitiser 500ml',
  'Omega-3 Fish Oil Softgels', 'Blood Pressure Monitor (Upper Arm, Automatic)', 'ORS Sachets', 'Baby Diapers Size 4', 'Sunscreen SPF 50+', 'Face Masks x50', 'Multivitamin Syrup']
const ROWS = NAMES.map((name, i) => ({
  listing_id: `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`, name, generic_name: i % 3 === 0 ? 'Generic name that is fairly long' : null,
  category: ['medicine', 'wellness', 'device', 'mother & baby'][i % 4], subcategory: ['Analgesics', 'Supplements', 'Monitors', 'Nappies'][i % 4],
  price_kobo: 25000 + i * 37000, availability: ['in_stock', 'low_stock', 'out_of_stock'][i % 3], max_order_qty: i % 3 === 2 ? 0 : 10,
  images: i % 2 ? [] : ['https://images.invalid/product.png'], description: 'A dependable product.\n\nTake as directed on the pack.', warnings: i === 0 ? 'Do not exceed the stated dose.' : null,
  published_at: `2026-12-${String(1 + i).padStart(2, '0')}`,
}))

function contentFor(design) {
  const base = starterContent(design.layout, { name: 'Kemi & Daughters Neighbourhood Pharmacy and Wellness Centre', phone: '08030000001', email: 'hello@kemi-and-daughters-pharmacy.ng', address: '14 Long Street Name Off Another Road', city: 'Ikeja', state: 'Lagos' })
  const applied = applyDesign({ template: design.layout, content: base, design, addSamples: true, sections: TEMPLATE_SECTIONS[design.layout] }).content
  const home = startPages()[0]
  const custom = {
    id: 'p_custom', title: 'Everything', slug: 'everything', isHome: false, status: 'published', showInNav: true, showInFooter: true, seo: { title: '', description: '' },
    sections: [
      newSection('hero', { heading: 'A very long hero heading that has to wrap on small phones without clipping', text: 'Supporting text.', primaryLabel: 'Shop now', primaryHref: '/shop', secondaryLabel: 'Contact us', secondaryHref: '/contact', imageUrl: 'https://images.invalid/hero.png' }),
      newSection('text_image', { heading: 'Text and image', body: 'Paragraph one.\n\nParagraph two.', imagePosition: 'left', linkLabel: 'More', linkHref: '/about' }),
      newSection('product_grid', { heading: 'Featured', limit: 8, columns: '4' }),
      newSection('product_grid', { heading: 'Compact list', limit: 4, style: 'compact' }),
      newSection('categories', { heading: 'Categories' }),
      newSection('promo_banner', { heading: 'Two for one on vitamins', text: 'Until Sunday.', buttonLabel: 'See offers', buttonHref: '/shop?category=wellness' }),
      newSection('features', { heading: 'Why us', items: [{ title: 'Qualified pharmacists', description: 'Always on duty.' }, { title: 'Fast delivery', description: 'Same day in Ikeja.' }, { title: 'Fair prices', description: 'Straight from our shelves.' }] }),
      newSection('gallery', { heading: 'Gallery', images: [{ url: 'https://images.invalid/1.png', caption: 'Front' }, { url: 'https://images.invalid/2.png', caption: 'Counter' }, { url: 'https://images.invalid/3.png', caption: 'Store' }] }),
      newSection('testimonials', { heading: 'Customers', items: [{ quote: 'Always helpful and patient.', author: 'Ada' }, { quote: 'Great prices.', author: 'Musa' }] }),
      newSection('faq', { heading: 'FAQ', items: [{ question: 'Do you deliver outside Lagos and what does it cost for very long questions?', answer: 'Yes.' }, { question: 'Can I pay online?', answer: 'Yes, by card or transfer.' }] }),
      newSection('contact_details', { heading: 'Contact' }), newSection('hours', { heading: 'Hours' }), newSection('location', { heading: 'Find us', note: 'Opposite the bank.' }),
      newSection('contact_form', { heading: 'Write to us' }), newSection('cta', { heading: 'Ready to order?', buttonLabel: 'Go to the shop', buttonHref: '/shop' }),
    ],
  }
  const pages = [home, ...SUGGESTED_PAGES.map((s) => s.make()), custom]
  return normalizeContent({ ...applied, about: { ...applied.about, headline: 'Care you can count on', description: 'We have served Ikeja since 1998.' },
    contact: { ...applied.contact, whatsapp: '08030000001' }, emergency: { phone: design.layout === 'hospital' ? '0800 000 0000' : '' },
    services: [{ title: 'Prescriptions', description: 'Dispensed by pharmacists.' }, { title: 'Health checks', description: 'Blood pressure and sugar.' }],
    departments: [{ title: 'Outpatients', description: 'By appointment.' }], team: [{ name: 'Dr A. Long-Name-Person', role: 'Medical Director' }],
    collections: [{ title: 'Skin care', description: 'Everyday routines.', category: 'wellness' }], concerns: ['Acne', 'Dry skin', 'Hyperpigmentation'],
    portfolio: [{ title: 'Analgesics', description: 'Pain relief range.' }], certifications: [{ title: 'NAFDAC', description: 'Registered.' }],
    testimonials: [{ quote: 'Lovely.', author: 'Bola' }], promotions: [{ title: 'December offer', body: '10% off vitamins.' }], health_tips: [{ title: 'Stay hydrated', body: 'Drink water.' }],
    social: { instagram: 'https://instagram.com/x', facebook: 'https://facebook.com/x' }, pages }, design.layout)
}

const ctxBase = { mode: 'live', commerceEnabled: true, cartCount: 3, onAddToCart: () => {}, onOpenCart: () => {}, onBuyNow: () => {}, onEnquiry: async () => {},
  productHref: (item) => `/products/${productPathSegment(item)}`,
  loadProducts: async ({ category, sort, limit }) => { const r = applyCatalogueQuery(ROWS, { ...parseCatalogueQuery(''), category: category || '', sort: sort || 'featured' }, limit || 24); return { items: r.items, categories: r.facets.categories } } }

function App() {
  const params = new URLSearchParams(location.search)
  const [view, setView] = useState({ design: params.get('design') || WEBSITE_DESIGNS[0].id, page: params.get('page') || '' })
  useEffect(() => { window.__setView = (v) => new Promise((resolve) => { setView((s) => ({ ...s, ...v })); setTimeout(resolve, 30) }) }, [])
  const design = WEBSITE_DESIGNS.find((d) => d.id === view.design)
  const content = useMemo(() => contentFor(design), [design])
  const business = { id: 'b', name: 'Kemi & Daughters Neighbourhood Pharmacy and Wellness Centre', city: 'Ikeja', state: 'Lagos' }
  const ctx = { ...ctxBase, currentPath: `/${view.page}`, navigate: (to) => setView((s) => ({ ...s, page: to.replace(/^\//, '').split('?')[0] })) }
  const catalogue = applyCatalogueQuery(ROWS, parseCatalogueQuery(''))
  const brand = siteBrand(content)
  if (view.page === 'shop') {
    const query = parseCatalogueQuery('category=medicine&min=100&availability=in_stock')
    const r = applyCatalogueQuery(ROWS, query)
    return <SiteRenderer template={design.layout} content={content} business={business} ctx={ctx}><ShopView title='Shop' query={query} onQuery={() => {}} result={{ ...r, loading: false }} ctx={ctx} brand={brand} /></SiteRenderer>
  }
  if (view.page === 'product') {
    return <SiteRenderer template={design.layout} content={content} business={business} ctx={ctx}><ProductView state={{ item: ROWS[0] }} ctx={ctx} brand={brand} /></SiteRenderer>
  }
  const { page } = resolvePage(content, view.page)
  return <SiteRenderer template={design.layout} content={content} business={business} page={page} catalogue={{ ...catalogue, items: catalogue.items.slice(0, 8), total: 12, categories: catalogue.facets.categories }} ctx={ctx} />
}

window.__designs = WEBSITE_DESIGNS.map((d) => d.id)
window.__pages = ['', ...SUGGESTED_PAGES.map((s) => s.make().slug), 'everything', 'shop', 'product']
createRoot(document.getElementById('root')).render(<App />)
