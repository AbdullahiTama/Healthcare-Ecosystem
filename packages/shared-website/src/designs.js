// Website templates for the template gallery: each one is a reusable definition, not a separate page layout.
//
// A template is data. It names one of the five built-in layouts (the database's website_templates keys, so a site
// saved with it passes save_website_draft without a migration), a set of design tokens the layouts read (type, shape,
// section bands, hero and header treatment), brand colours, and optional sample text for sections a business has not
// filled in yet. The renderer turns the tokens into CSS custom properties; a site with no design set renders exactly
// as before, because every place that reads a token falls back to the layout's own value.
//
// All templates here are original CareHub designs. They use system font stacks only (nothing is downloaded or
// licensed) and no third-party images: a business adds its own logo, cover and photos.
//
// Kept free of React so the gallery, the editor and the tests can use it without rendering anything.

export const DESIGN_SCHEMA_VERSION = 1

// The tokens a design may set, with what each value means. '' means "the layout's own look".
export const DESIGN_OPTIONS = {
  typography: ['modern', 'classic', 'friendly'],
  shape: ['soft', 'rounded', 'crisp'],
  bands: ['neutral', 'tinted', 'plain'],
  hero: ['standard', 'brand'],
  header: ['standard', 'brand'],
}

export const TYPOGRAPHY_LABELS = { modern: 'Modern sans', classic: 'Classic serif headings', friendly: 'Friendly sans' }
export const SHAPE_LABELS = { soft: 'Soft corners', rounded: 'Rounded', crisp: 'Crisp, square corners' }

const FONT_STACKS = {
  modern: "'Inter', 'Segoe UI', system-ui, -apple-system, sans-serif",
  classic: "'Inter', 'Segoe UI', system-ui, -apple-system, sans-serif",
  friendly: "'Avenir Next', 'Avenir', 'Nunito', 'Segoe UI', system-ui, -apple-system, sans-serif",
}
const HEADING_STACKS = {
  modern: FONT_STACKS.modern,
  classic: "'Iowan Old Style', 'Palatino Linotype', Georgia, 'Times New Roman', serif",
  friendly: FONT_STACKS.friendly,
}
const SHAPES = {
  soft: { radius: '14px', radiusSm: '10px', button: '999px' },
  rounded: { radius: '22px', radiusSm: '14px', button: '999px' },
  crisp: { radius: '4px', radiusSm: '4px', button: '6px' },
}

export const DESIGN_CATEGORIES = [
  { id: 'pharmacy', label: 'Pharmacy' },
  { id: 'hospital', label: 'Hospital' },
  { id: 'clinic', label: 'Clinic & medical centre' },
  { id: 'laboratory', label: 'Diagnostic laboratory' },
  { id: 'aesthetic', label: 'Aesthetics & skin' },
  { id: 'wellness', label: 'Spa & wellness' },
  { id: 'beauty', label: 'Beauty & hair care' },
  { id: 'manufacturer', label: 'Manufacturer & importer' },
  { id: 'distributor', label: 'Wholesale & distribution' },
  { id: 'general', label: 'Other healthcare' },
]

export const DESIGN_STYLES = [
  { id: 'clean', label: 'Clean' },
  { id: 'friendly', label: 'Friendly' },
  { id: 'bold', label: 'Bold' },
  { id: 'classic', label: 'Classic' },
  { id: 'clinical', label: 'Clinical' },
  { id: 'elegant', label: 'Elegant' },
  { id: 'corporate', label: 'Corporate' },
]

// Which gallery category a business type belongs to, so the gallery opens on templates for that business.
const CATEGORY_FOR_TYPE = {
  pharmacy: 'pharmacy', hospital: 'hospital', clinic: 'clinic', laboratory: 'laboratory', aesthetic: 'aesthetic', spa: 'wellness',
  cosmetics: 'beauty', haircare: 'beauty', manufacturer_importer: 'manufacturer', wholesale: 'distributor', other: 'general',
}
export const designCategoryFor = (businessType) => CATEGORY_FOR_TYPE[businessType] || 'general'

// The templates. `layout` is the database template key; `sections` is what the layout can show (TEMPLATE_SECTIONS),
// so the gallery can list them; `samples` only ever fills sections that are empty, and only when the owner asks.
export const WEBSITE_DESIGNS = [
  {
    id: 'neighbourhood-pharmacy', version: 1, name: 'Neighbourhood Pharmacy', layout: 'pharmacy', category: 'pharmacy', styles: ['friendly', 'clean'],
    description: 'Warm and easy to scan: open-now status, opening hours beside the banner, services, then the shop.',
    useCases: ['Community pharmacy', 'Walk-in customers', 'Click and collect'],
    colors: { primaryColor: '#0e6f5a', accentColor: '#d97706' },
    design: { typography: 'friendly', shape: 'rounded', bands: 'tinted', hero: 'standard', header: 'standard' },
    samples: {
      tagline: 'Your local pharmacy for prescriptions, everyday health and friendly advice.',
      services: [
        { title: 'Prescriptions', description: 'Bring your prescription and our pharmacists will dispense and explain your medicines.' },
        { title: 'Health checks', description: 'Ask in store about the checks we offer and when they are available.' },
        { title: 'Medicine advice', description: 'Talk to a pharmacist about how to take your medicines safely.' },
      ],
    },
  },
  {
    id: 'pharmacy-express', version: 1, name: 'Pharmacy Express', layout: 'pharmacy', category: 'pharmacy', styles: ['bold', 'clean'],
    description: 'A bold, shop-first look with a full-colour banner and header for pharmacies that sell a lot online.',
    useCases: ['Online orders', 'Large product range', 'Delivery'],
    colors: { primaryColor: '#14532d', accentColor: '#ea580c' },
    design: { typography: 'modern', shape: 'crisp', bands: 'neutral', hero: 'brand', header: 'brand' },
    samples: {
      tagline: 'Order your everyday health products online and collect in store.',
    },
  },
  {
    id: 'specialist-hospital', version: 1, name: 'Specialist Hospital', layout: 'hospital', category: 'hospital', styles: ['classic', 'clinical'],
    description: 'Calm and trustworthy, with serif headings, departments and the care team up front, and appointment requests.',
    useCases: ['Hospital', 'Specialist centre', 'Appointments'],
    colors: { primaryColor: '#1e3a8a', accentColor: '#b91c1c' },
    design: { typography: 'classic', shape: 'soft', bands: 'neutral', hero: 'standard', header: 'standard' },
    samples: {
      tagline: 'Specialist care with experienced clinicians, close to home.',
      departments: [
        { title: 'Outpatient clinics', description: 'Consultations with our doctors by appointment.' },
        { title: 'Diagnostics', description: 'Tests and scans to support your diagnosis.' },
        { title: 'Inpatient care', description: 'Ward care with nursing support around the clock.' },
      ],
    },
  },
  {
    id: 'family-clinic', version: 1, name: 'Family Clinic', layout: 'hospital', category: 'clinic', styles: ['friendly'],
    description: 'Approachable and bright: a full-colour welcome, rounded cards and a clear way to request an appointment.',
    useCases: ['Clinic', 'Medical centre', 'Family practice'],
    colors: { primaryColor: '#0f766e', accentColor: '#e11d48' },
    design: { typography: 'friendly', shape: 'rounded', bands: 'tinted', hero: 'brand', header: 'standard' },
    samples: {
      tagline: 'Care for every member of the family, from check-ups to follow-ups.',
      departments: [
        { title: 'General consultations', description: 'See a doctor about any health concern.' },
        { title: 'Child health', description: 'Check-ups and care for babies and children.' },
        { title: 'Follow-up care', description: 'Ongoing support for long-term conditions.' },
      ],
    },
  },
  {
    id: 'diagnostic-lab', version: 1, name: 'Diagnostic Lab', layout: 'hospital', category: 'laboratory', styles: ['clinical', 'clean'],
    description: 'Precise and uncluttered, with a coloured header, square corners and the tests you offer listed clearly.',
    useCases: ['Laboratory', 'Diagnostic centre', 'Sample collection'],
    colors: { primaryColor: '#3730a3', accentColor: '#0891b2' },
    design: { typography: 'modern', shape: 'crisp', bands: 'plain', hero: 'standard', header: 'brand' },
    samples: {
      tagline: 'Accurate tests with clear results, and staff who explain what happens next.',
      departments: [
        { title: 'Blood tests', description: 'Routine and specialist blood tests.' },
        { title: 'Sample collection', description: 'Ask about collection times and how to prepare.' },
        { title: 'Results', description: 'How and when you receive your results.' },
      ],
    },
  },
  {
    id: 'skin-aesthetics', version: 1, name: 'Skin & Aesthetics', layout: 'cosmetics', category: 'aesthetic', styles: ['elegant', 'clean'],
    description: 'Image-led and refined, with collections, shop-by-concern and a modern type treatment.',
    useCases: ['Aesthetic clinic', 'Skin care', 'Treatments and products'],
    colors: { primaryColor: '#7c2d12', accentColor: '#a16207' },
    design: { typography: 'modern', shape: 'crisp', bands: 'neutral', hero: 'standard', header: 'standard' },
    samples: { tagline: 'Considered skin care and treatments, explained clearly.' },
  },
  {
    id: 'spa-wellness', version: 1, name: 'Spa & Wellness', layout: 'cosmetics', category: 'wellness', styles: ['elegant', 'classic'],
    description: 'Soft and unhurried, with serif headings and gentle tinted sections for spas and wellness centres.',
    useCases: ['Spa', 'Wellness centre', 'Massage and therapies'],
    colors: { primaryColor: '#4d7c0f', accentColor: '#b45309' },
    design: { typography: 'classic', shape: 'rounded', bands: 'tinted', hero: 'standard', header: 'standard' },
    samples: { tagline: 'Time to rest, restore and look after yourself.' },
  },
  {
    id: 'beauty-label', version: 1, name: 'Beauty Label', layout: 'cosmetics', category: 'beauty', styles: ['bold', 'elegant'],
    description: 'A confident brand store for beauty and hair-care businesses, built around collections and products.',
    useCases: ['Beauty brand', 'Hair care', 'Salon products'],
    colors: { primaryColor: '#9d174d', accentColor: '#b45309' },
    design: { typography: 'friendly', shape: 'soft', bands: 'neutral', hero: 'standard', header: 'standard' },
    samples: { tagline: 'Products we love, chosen for real routines.' },
  },
  {
    id: 'manufacturer-trade', version: 1, name: 'Manufacturer Trade', layout: 'manufacturer', category: 'manufacturer', styles: ['corporate', 'bold'],
    description: 'A corporate site with product ranges, certifications, capabilities and a trade catalogue table.',
    useCases: ['Manufacturer', 'Importer', 'Trade enquiries'],
    colors: { primaryColor: '#1e3a5f', accentColor: '#c2410c' },
    design: { typography: 'modern', shape: 'crisp', bands: 'neutral', hero: 'standard', header: 'standard' },
    samples: {
      tagline: 'Quality healthcare products, made and supplied to a consistent standard.',
      capabilities: [
        { title: 'Manufacturing', description: 'Describe what you make and the standards you follow.' },
        { title: 'Supply', description: 'Describe how you supply distributors and retailers.' },
      ],
    },
  },
  {
    id: 'distribution-network', version: 1, name: 'Distribution Network', layout: 'manufacturer', category: 'distributor', styles: ['corporate', 'classic'],
    description: 'Built for wholesalers: regions served, product ranges and a quick way for retailers to ask for a quote.',
    useCases: ['Wholesale', 'Distributor', 'Retailer accounts'],
    colors: { primaryColor: '#134e4a', accentColor: '#b45309' },
    design: { typography: 'classic', shape: 'soft', bands: 'tinted', hero: 'standard', header: 'standard' },
    samples: { tagline: 'Reliable supply of healthcare products to pharmacies and clinics.' },
  },
  {
    id: 'health-services', version: 1, name: 'Health Services', layout: 'general', category: 'general', styles: ['clean', 'friendly'],
    description: 'A simple, flexible site: about, services, products and contact, for any healthcare business.',
    useCases: ['Any healthcare business', 'Services and products', 'Simple site'],
    colors: { primaryColor: '#0e6f5a', accentColor: '#2563eb' },
    design: { typography: 'modern', shape: 'soft', bands: 'neutral', hero: 'standard', header: 'standard' },
    samples: {
      tagline: 'Healthcare services you can rely on.',
      services: [
        { title: 'Our main service', description: 'Describe what you offer and who it is for.' },
        { title: 'Another service', description: 'Describe how customers can use it.' },
      ],
    },
  },
]

export const getDesign = (id) => WEBSITE_DESIGNS.find((d) => d.id === id) || null

// Search and filter for the gallery: free text over the name, description and use cases; category and style ids.
export function filterDesigns({ query = '', category = '', style = '' } = {}, designs = WEBSITE_DESIGNS) {
  const q = query.trim().toLowerCase()
  return designs.filter((d) => {
    if (category && d.category !== category) return false
    if (style && !d.styles.includes(style)) return false
    if (!q) return true
    const text = [d.name, d.description, ...d.useCases, categoryLabel(d.category), ...d.styles].join(' ').toLowerCase()
    return q.split(/\s+/).every((w) => text.includes(w))
  })
}
export const categoryLabel = (id) => DESIGN_CATEGORIES.find((c) => c.id === id)?.label || 'Other healthcare'
export const styleLabel = (id) => DESIGN_STYLES.find((s) => s.id === id)?.label || id

const pick = (v, allowed) => (allowed.includes(v) ? v : '')

// The stored design, cleaned: only known template ids and token values survive, so nothing a business types can reach
// a style. An empty result means "the layout's own look".
export function normalizeDesign(raw) {
  const d = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
  const preset = typeof d.preset === 'string' && getDesign(d.preset) ? d.preset : ''
  const version = Number.isInteger(d.version) && d.version > 0 && d.version < 1000 ? d.version : 0
  return {
    preset,
    version: preset ? version || 1 : 0,
    typography: pick(d.typography, DESIGN_OPTIONS.typography),
    shape: pick(d.shape, DESIGN_OPTIONS.shape),
    bands: pick(d.bands, DESIGN_OPTIONS.bands),
    hero: pick(d.hero, DESIGN_OPTIONS.hero),
    header: pick(d.header, DESIGN_OPTIONS.header),
  }
}

// The CSS custom properties a design sets on the site's root. Nothing is set for a token the design leaves empty, so
// the layouts' fallbacks (their original values) apply.
export function designVars(design, branding) {
  const d = normalizeDesign(design)
  const vars = {}
  if (d.typography) {
    vars['--site-font'] = FONT_STACKS[d.typography]
    vars['--site-heading-font'] = HEADING_STACKS[d.typography]
  }
  if (d.shape) {
    const s = SHAPES[d.shape]
    vars['--site-radius'] = s.radius
    vars['--site-radius-sm'] = s.radiusSm
    vars['--site-btn-radius'] = s.button
  }
  if (d.bands === 'tinted') vars['--site-band'] = `${branding?.primaryColor || '#0e6f5a'}0f`
  if (d.bands === 'neutral') vars['--site-band'] = '#f9fafb'
  if (d.bands === 'plain') vars['--site-band'] = '#ffffff'
  return vars
}

// Sample text a template put in and the owner has not changed yet. Publishing waits until it is replaced, so sample
// text can never go live by accident.
export function sampleTextLeft(content) {
  const design = getDesign(content?.design?.preset)
  if (!design?.samples) return []
  const left = []
  const s = design.samples
  if (s.tagline && content.about?.tagline === s.tagline) left.push('the tagline in About')
  for (const key of ['services', 'departments', 'capabilities']) {
    const sample = s[key]
    if (!sample?.length) continue
    const titles = new Set(sample.map((x) => `${x.title}|${x.description}`))
    if ((content[key] || []).some((x) => titles.has(`${x.title}|${x.description}`))) left.push(SAMPLE_SECTION_NAMES[key])
  }
  return left
}
const SAMPLE_SECTION_NAMES = { services: 'Services', departments: 'Departments', capabilities: 'Capabilities' }

// What applying a template would fill with sample text: only sections that are empty now and that the layout shows.
export function sampleFill(content, design, sections) {
  const fill = {}
  const s = design?.samples || {}
  if (s.tagline && !content.about?.tagline) fill.tagline = s.tagline
  for (const key of ['services', 'departments', 'capabilities']) {
    if (s[key]?.length && sections.includes(key) && !(content[key] || []).length) fill[key] = s[key]
  }
  return fill
}

// Applies a template to a draft. Pure: returns the new template key and content, and a plain list of what changed and
// what was kept, for the confirmation dialog. It never touches the web address, domain, publishing status, search
// description, contact details, hours, enquiry settings, social links, logo, cover or any text the business wrote.
export function applyDesign({ template, content, design, useColors = true, addSamples = false, sections = [] }) {
  const next = structuredClone(content)
  const changes = []
  if (template !== design.layout) changes.push('Layout')
  next.design = { preset: design.id, version: design.version, ...design.design }
  changes.push('Fonts, corners and section style')
  if (useColors) {
    const same = next.branding.primaryColor === design.colors.primaryColor && next.branding.accentColor === design.colors.accentColor
    next.branding = { ...next.branding, ...design.colors }
    if (!same) changes.push('Brand colours')
  }
  if (addSamples) {
    const fill = sampleFill(content, design, sections)
    if (fill.tagline) next.about = { ...next.about, tagline: fill.tagline }
    for (const key of ['services', 'departments', 'capabilities']) if (fill[key]) next[key] = structuredClone(fill[key])
    if (Object.keys(fill).length) changes.push('Sample text in empty sections (replace it before publishing)')
  }
  return { template: design.layout, content: next, changes }
}

// What an apply always keeps, said in the confirmation dialog.
export const APPLY_KEEPS = [
  'Your web address and custom domain',
  'What is live now: nothing changes on your public site until you publish',
  'Your contact details, opening hours and search description',
  'Your logo, cover image and everything you have written',
  'Your products, enquiry settings and social links',
]
