// "Design and content": every field of the website, grouped into sections that open on demand. The essentials (design,
// about, contact) start open; the rest show a one-line summary until opened. Presentation only: the page owns the
// content, the save and the uploads. The fields themselves are unchanged from the earlier Design and Content tabs.
import { useEffect, useRef } from 'react'
import { ChevronDown } from 'lucide-react'
import { SECTION_LABELS, TEMPLATE_SECTIONS } from '@care-ecosystem/shared-website'
import { theme } from '../../../styles/theme'
import { Card, Inp, Textarea, Toggle } from '../../../components/ui'
import { FieldGroup, HoursEditor, ImageField, ItemsEditor, TagsEditor } from './EditorFields'
import TemplateGallery from './TemplateGallery'

const { gray600, gray500, border } = theme

// One collapsible section. <details>/<summary> gives keyboard and screen reader support without script.
function Section({ id, title, summary, open, children }) {
  return (
    <details id={`website-section-${id}`} open={open} style={{ borderTop: `1px solid ${border}`, padding: '4px 0' }}>
      <summary style={{ cursor: 'pointer', listStyle: 'none', display: 'flex', alignItems: 'center', gap: 10, padding: '12px 0' }}>
        <ChevronDown size={16} aria-hidden color={gray500} />
        <span style={{ fontWeight: 700, fontSize: 15 }}>{title}</span>
        {summary && <span style={{ fontSize: 12, color: gray600, marginLeft: 'auto', textAlign: 'right' }}>{summary}</span>}
      </summary>
      <div style={{ paddingBottom: 8 }}>{children}</div>
    </details>
  )
}

const countOf = (n, one, many = `${one}s`) => (n ? `${n} ${n === 1 ? one : many}` : 'None yet')

// `only` limits the panel to some sections (the setup wizard shows them a step at a time, all open).
export default function DesignContentPanel({ form, content, templates, businessType, setContent, onChooseTemplate, onPreviewTemplate, upload, focusSection, only }) {
  const shows = (id) => !only || only.includes(id)
  const opens = (byDefault) => (only ? true : byDefault)
  const sections = new Set(TEMPLATE_SECTIONS[form.template] || TEMPLATE_SECTIONS.general)
  const has = (s) => sections.has(s)
  const ref = useRef(null)

  // A readiness "Fix" link opens its section and brings it into view.
  useEffect(() => {
    if (!focusSection || !ref.current) return
    const el = ref.current.querySelector(`#website-section-${focusSection}`)
    if (el) { el.open = true; el.scrollIntoView?.({ behavior: 'smooth', block: 'start' }) }
  }, [focusSection])

  const openDays = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'].filter((d) => !content.hours[d].closed).length
  const templateExtras = ['emergency', 'services', 'departments', 'team', 'insurance', 'facilities', 'portfolio', 'capabilities', 'certifications', 'distribution', 'collections', 'concerns', 'health_tips', 'social'].filter(has)

  return (
    <Card>
      <div ref={ref}>
        {shows('design') && <Section id='design' title='Design' summary={templates.find((t) => t.key === form.template)?.label || form.template} open={opens(true)}>
          <FieldGroup title='Template' description='Each template has its own layout and sections for your kind of business. Preview one with your content before you switch; your content is kept.'>
            <TemplateGallery templates={templates} value={form.template} businessType={businessType} onChoose={onChooseTemplate} onPreview={onPreviewTemplate} />
          </FieldGroup>
        </Section>}

        {shows('brand') && <Section id='brand' title='Brand' summary={content.branding.logoUrl ? 'Logo added' : 'No logo yet'} open={opens(true)}>
          <FieldGroup title='Colours, logo and cover'>
            <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap' }}>
              {[['primaryColor', 'Main colour'], ['accentColor', 'Accent colour']].map(([k, label]) => (
                <label key={k} style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13 }}>
                  <input type='color' value={content.branding[k]} onChange={(e) => setContent(['branding', k], e.target.value)} aria-label={label} /> {label} <code>{content.branding[k]}</code>
                </label>
              ))}
            </div>
            <ImageField label='Logo' value={content.branding.logoUrl} onChange={(v) => setContent(['branding', 'logoUrl'], v)} onUpload={upload('logo')} hint='Square or wide, PNG with a transparent background works best.' />
            <ImageField label='Cover image' value={content.branding.coverUrl} onChange={(v) => setContent(['branding', 'coverUrl'], v)} onUpload={upload('cover')} hint='Wide photo, at least 1600 px across.' />
            {form.template === 'cosmetics' && (
              <ItemsEditor label='Banner slides' items={content.branding.banners} onChange={(v) => setContent(['branding', 'banners'], v)} fields={['imageUrl', 'title', 'subtitle']} labels={{ subtitle: 'Subtitle' }} max={6} addLabel='Add slide' onUpload={upload('banner')} />
            )}
          </FieldGroup>
        </Section>}

        {shows('about') && <Section id='about' title='About your business' summary={content.about.headline || content.about.description ? 'Written' : 'Missing (required)'} open={opens(true)}>
          <FieldGroup title='About'>
            <Inp label='Headline' value={content.about.headline} onChange={(v) => setContent(['about', 'headline'], v)} maxLength={120} />
            <Inp label='Tagline' value={content.about.tagline} onChange={(v) => setContent(['about', 'tagline'], v)} maxLength={600} />
            <Textarea label='Description' value={content.about.description} onChange={(v) => setContent(['about', 'description'], v)} rows={5} maxLength={2400} />
            {form.template === 'manufacturer' && <Inp label='Year established' value={content.about.established} onChange={(v) => setContent(['about', 'established'], v)} maxLength={4} inputMode='numeric' />}
          </FieldGroup>
        </Section>}

        {shows('contact') && <Section id='contact' title='Contact and location' summary={content.contact.phone || content.contact.email || content.contact.whatsapp ? [content.contact.city, content.contact.state].filter(Boolean).join(', ') || 'Contact added' : 'Missing (required)'} open={opens(true)}>
          <FieldGroup title='Contact and location' description='At least one of phone, WhatsApp or email is needed to publish.'>
            <div style={{ display: 'grid', gap: 12, gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))' }}>
              <Inp label='Phone' value={content.contact.phone} onChange={(v) => setContent(['contact', 'phone'], v)} type='tel' />
              <Inp label='WhatsApp' value={content.contact.whatsapp} onChange={(v) => setContent(['contact', 'whatsapp'], v)} type='tel' />
              <Inp label='Email' value={content.contact.email} onChange={(v) => setContent(['contact', 'email'], v)} type='email' />
            </div>
            <Inp label='Address' value={content.contact.address} onChange={(v) => setContent(['contact', 'address'], v)} />
            <div style={{ display: 'grid', gap: 12, gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))' }}>
              <Inp label='City' value={content.contact.city} onChange={(v) => setContent(['contact', 'city'], v)} />
              <Inp label='State' value={content.contact.state} onChange={(v) => setContent(['contact', 'state'], v)} />
              <Inp label='Map link (optional)' value={content.contact.mapUrl} onChange={(v) => setContent(['contact', 'mapUrl'], v)} placeholder='https://maps.google.com/…' />
            </div>
          </FieldGroup>
        </Section>}

        {shows('hours') && <Section id='hours' title='Opening hours' summary={openDays ? `Open ${openDays} day${openDays === 1 ? '' : 's'} a week` : 'Closed every day'} open={opens(false)}>
          <FieldGroup title='Opening hours'>
            <HoursEditor hours={content.hours} onChange={(h) => setContent(['hours'], { ...h, note: content.hours.note })} />
            <Inp label='Hours note' value={content.hours.note} onChange={(v) => setContent(['hours', 'note'], v)} placeholder='e.g. Open on public holidays 10:00–16:00' />
          </FieldGroup>
        </Section>}

        {shows('extras') && templateExtras.length > 0 && (
          <Section id='extras' title='Sections for your template' summary={templateExtras.map((s) => SECTION_LABELS[s]).slice(0, 3).join(', ') + (templateExtras.length > 3 ? '…' : '')} open={opens(false)}>
            {has('emergency') && (
              <FieldGroup title={SECTION_LABELS.emergency} description='Shown at the very top of every page.'>
                <Inp label='Emergency phone' value={content.emergency.phone} onChange={(v) => setContent(['emergency', 'phone'], v)} type='tel' />
                <Inp label='Emergency note' value={content.emergency.note} onChange={(v) => setContent(['emergency', 'note'], v)} placeholder='e.g. 24-hour accident and emergency' />
              </FieldGroup>
            )}
            {has('services') && <FieldGroup title={SECTION_LABELS.services}><ItemsEditor label='Services' items={content.services} onChange={(v) => setContent(['services'], v)} addLabel='Add service' /></FieldGroup>}
            {has('departments') && <FieldGroup title={SECTION_LABELS.departments}><ItemsEditor label='Departments' items={content.departments} onChange={(v) => setContent(['departments'], v)} addLabel='Add department' /></FieldGroup>}
            {has('team') && <FieldGroup title={SECTION_LABELS.team} description='Only add people who have agreed to appear on your website.'><ItemsEditor label='Team members' items={content.team} onChange={(v) => setContent(['team'], v)} fields={['name', 'role', 'imageUrl']} addLabel='Add person' onUpload={upload('team')} /></FieldGroup>}
            {(has('insurance') || has('facilities')) && (
              <FieldGroup title='Insurance and facilities'>
                <TagsEditor label={SECTION_LABELS.insurance} items={content.insurance} onChange={(v) => setContent(['insurance'], v)} placeholder='e.g. NHIA' />
                <TagsEditor label={SECTION_LABELS.facilities} items={content.facilities} onChange={(v) => setContent(['facilities'], v)} placeholder='e.g. 24-hour laboratory' />
              </FieldGroup>
            )}
            {has('portfolio') && <FieldGroup title={SECTION_LABELS.portfolio}><ItemsEditor label='Product ranges' items={content.portfolio} onChange={(v) => setContent(['portfolio'], v)} fields={['title', 'description', 'imageUrl']} max={12} addLabel='Add range' onUpload={upload('range')} /></FieldGroup>}
            {has('capabilities') && <FieldGroup title={SECTION_LABELS.capabilities}><ItemsEditor label='Capabilities' items={content.capabilities} onChange={(v) => setContent(['capabilities'], v)} max={12} addLabel='Add capability' /></FieldGroup>}
            {has('certifications') && <FieldGroup title={SECTION_LABELS.certifications} description='Shown as stated by your business. Only list registrations you hold.'><ItemsEditor label='Certifications' items={content.certifications} onChange={(v) => setContent(['certifications'], v)} max={12} addLabel='Add certification' /></FieldGroup>}
            {has('distribution') && (
              <FieldGroup title={SECTION_LABELS.distribution}>
                <TagsEditor label='Regions served' items={content.distribution.regions} onChange={(v) => setContent(['distribution', 'regions'], v)} placeholder='e.g. Lagos' />
                <Inp label='Distribution note' value={content.distribution.note} onChange={(v) => setContent(['distribution', 'note'], v)} />
              </FieldGroup>
            )}
            {has('collections') && <FieldGroup title={SECTION_LABELS.collections} description='Shop category links a collection to the products in that Online Store category.'><ItemsEditor label='Collections' items={content.collections} onChange={(v) => setContent(['collections'], v)} fields={['title', 'description', 'category', 'imageUrl']} max={12} addLabel='Add collection' onUpload={upload('collection')} /></FieldGroup>}
            {has('concerns') && <FieldGroup title={SECTION_LABELS.concerns}><TagsEditor label='Concerns' items={content.concerns} onChange={(v) => setContent(['concerns'], v)} placeholder='e.g. Acne' /></FieldGroup>}
            {has('health_tips') && <FieldGroup title={SECTION_LABELS.health_tips} description='General information only, not individual medical advice.'><ItemsEditor label='Health tips' items={content.health_tips} onChange={(v) => setContent(['health_tips'], v)} fields={['title', 'body']} max={6} addLabel='Add tip' /></FieldGroup>}
            {has('social') && (
              <FieldGroup title={SECTION_LABELS.social}>
                {['instagram', 'facebook', 'tiktok', 'x', 'youtube'].map((k) => <Inp key={k} label={k === 'x' ? 'X' : k[0].toUpperCase() + k.slice(1)} value={content.social[k]} onChange={(v) => setContent(['social', k], v)} placeholder='https://' />)}
              </FieldGroup>
            )}
          </Section>
        )}

        {shows('promotions') && <Section id='promotions' title='Promotions and testimonials' summary={`${countOf(content.promotions.length, 'promotion')} · ${countOf(content.testimonials.length, 'testimonial')}`} open={opens(false)}>
          <FieldGroup title={SECTION_LABELS.promotions} description='Announcements and offers. Prices charged at checkout are the product prices in your Online Store.'>
            <ItemsEditor label='Promotions' items={content.promotions} onChange={(v) => setContent(['promotions'], v)} fields={['title', 'body', 'startsOn', 'endsOn']} max={6} addLabel='Add promotion' />
          </FieldGroup>
          <FieldGroup title={SECTION_LABELS.testimonials} description='Only publish testimonials you have permission to share.'>
            <ItemsEditor label='Testimonials' items={content.testimonials} onChange={(v) => setContent(['testimonials'], v)} fields={['quote', 'author']} max={12} addLabel='Add testimonial' />
            <Toggle label='Show my CareFind reviews' desc='Ratings and comments from CareFind customers, without their names.' value={content.showReviews} onChange={(v) => setContent(['showReviews'], v)} />
          </FieldGroup>
        </Section>}

        {shows('enquiries') && <Section id='enquiries' title='Enquiries' summary={content.enquiries.enabled ? (content.enquiries.appointments ? 'Enquiries and appointment requests on' : 'Enquiries on') : 'Off'} open={opens(false)}>
          <FieldGroup title='Enquiries'>
            <Toggle label='Accept enquiries from the website' desc='Visitors can send you a message; you see it under Enquiries.' value={content.enquiries.enabled} onChange={(v) => setContent(['enquiries', 'enabled'], v)} />
            <Toggle label='Accept appointment requests' desc='Visitors can ask for an appointment date; you confirm by phone or email.' value={content.enquiries.appointments} onChange={(v) => setContent(['enquiries', 'appointments'], v)} />
          </FieldGroup>
        </Section>}

        {shows('seo') && <Section id='seo' title='Search engines' summary={content.seo.description ? 'Description written' : 'No description yet'} open={opens(false)}>
          <FieldGroup title='Search engine listing'>
            <Inp label='Search engine description' value={content.seo.description} onChange={(v) => setContent(['seo', 'description'], v)} maxLength={160} helperText='Up to 160 characters, shown in search results.' />
          </FieldGroup>
        </Section>}
      </div>
    </Card>
  )
}
