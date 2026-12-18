// Guided setup for a business with no website yet: Design, Business information, Products and services, Preview,
// Publish. The draft starts from the business profile (starterContent) with the template suggested for its type. Any
// step can be opened at any time; nothing is public until the owner publishes, and Publish needs a saved draft that
// passes the same checks publish_website makes. The page owns the draft and every action, and hands in the views it
// shares with its tabs (the template gallery, the products panel, the preview); this is presentation.
import { Check } from 'lucide-react'
import { theme } from '../../../styles/theme'
import { Card, GhostBtn, Inp, TealBtn } from '../../../components/ui'
import { SETUP_STEPS, stepComplete } from '../services/readiness'
import { publicSiteUrl } from '../services/websiteService'
import { FieldGroup, ItemsEditor } from './EditorFields'
import DesignContentPanel from './DesignContentPanel'
import ReadinessChecklist from './ReadinessChecklist'
import { FORM_PANEL, PANEL } from './panelStyles'

const { gray600, border, tealDeep, tealMist, success } = theme
const headingStyle = { margin: 0, fontSize: theme.type.h3.size, fontWeight: theme.type.h3.weight, lineHeight: theme.type.h3.lineHeight, color: theme.textDark }

// Where a readiness "Fix" link leads inside the setup: the step that holds the field.
const BUSINESS_FIELDS = ['about', 'contact', 'hours', 'seo']
const stepFor = (tab, field) => (BUSINESS_FIELDS.includes(field) ? 'business' : tab === 'publish' ? 'publish' : 'design')

export default function SetupWizard({
  step, onStep, form, content, setContent, upload, readiness, sections, templatesView, productsPanel, preview,
  slugError, onSlugChange, website, dirty, busy, onSave, onPublish,
}) {
  const index = Math.max(0, SETUP_STEPS.findIndex((s) => s.key === step))
  const current = SETUP_STEPS[index]
  const go = (i) => onStep(SETUP_STEPS[Math.min(SETUP_STEPS.length - 1, Math.max(0, i))].key)
  const canPublish = !!website && !dirty && readiness.canPublish

  return (
    <div style={{ display: 'grid', gap: theme.layout.stackGap }}>
      <Card style={PANEL}>
        <h3 style={headingStyle}>Set up your website in five steps</h3>
        <p style={{ margin: `${theme.space[2]}px 0 ${theme.space[6]}px`, fontSize: theme.type.bodySm.size, color: gray600 }}>We filled in what we know from your business profile. Save at any time; nothing is public until you publish.</p>
        <nav aria-label='Website setup steps'>
          <ol style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', gap: theme.layout.toolbarGap, overflowX: 'auto' }}>
            {SETUP_STEPS.map((s, i) => {
              const active = i === index
              const done = stepComplete(s, readiness) && i < index
              return (
                <li key={s.key} style={{ flex: 'none' }}>
                  <button type='button' onClick={() => go(i)} aria-current={active ? 'step' : undefined}
                    style={{ display: 'inline-flex', alignItems: 'center', gap: theme.space[4], minHeight: 44, padding: `0 ${theme.space[6]}px`, borderRadius: theme.radius.full, cursor: 'pointer', whiteSpace: 'nowrap', fontWeight: 700, fontSize: theme.type.bodySm.size, fontFamily: theme.fontFamily, border: `1px solid ${active ? tealDeep : border}`, background: active ? tealMist : '#fff', color: active ? tealDeep : gray600 }}>
                    <span aria-hidden style={{ width: 20, height: 20, borderRadius: '50%', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', fontSize: 11, background: done ? success : active ? tealDeep : border, color: done || active ? '#fff' : gray600 }}>
                      {done ? <Check size={12} /> : i + 1}
                    </span>
                    {s.label}
                  </button>
                </li>
              )
            })}
          </ol>
        </nav>
      </Card>

      <section aria-labelledby='setup-step-title' style={{ display: 'grid', gap: theme.layout.stackGap }}>
        <h3 id='setup-step-title' style={headingStyle}>Step {index + 1} of {SETUP_STEPS.length}: {current.label}</h3>

        {current.key === 'design' && (
          <>
            {templatesView}
            <DesignContentPanel form={form} content={content} setContent={setContent} upload={upload} only={['brand']} />
          </>
        )}

        {current.key === 'business' && (
          <DesignContentPanel form={form} content={content} setContent={setContent} upload={upload} only={['about', 'contact', 'hours', 'seo']} />
        )}

        {current.key === 'products' && (
          <Card style={FORM_PANEL}>
            {(sections.has('services') || sections.has('departments')) && (
              <FieldGroup title={sections.has('departments') ? 'Departments and services' : 'Services'} description='What you offer besides products, shown as cards on your website.'>
                {sections.has('services') && <ItemsEditor label='Services' items={content.services} onChange={(v) => setContent(['services'], v)} addLabel='Add service' />}
                {sections.has('departments') && <ItemsEditor label='Departments' items={content.departments} onChange={(v) => setContent(['departments'], v)} addLabel='Add department' />}
              </FieldGroup>
            )}
            {productsPanel}
          </Card>
        )}

        {current.key === 'preview' && preview}

        {current.key === 'publish' && (
          <Card style={FORM_PANEL}>
            <FieldGroup title='Web address'>
              <Inp label='Address' value={form.slug} onChange={onSlugChange} error={slugError || undefined} helperText={`Your site: ${publicSiteUrl(form.slug || 'your-name')}`} maxLength={48} />
            </FieldGroup>
            <FieldGroup title='Ready to publish?'>
              <ReadinessChecklist readiness={readiness} onGoTo={(tab, field) => onStep(stepFor(tab, field))} onSave={onSave} saving={busy === 'save'} />
            </FieldGroup>
            <div style={{ display: 'flex', gap: theme.layout.toolbarGap, flexWrap: 'wrap', alignItems: 'center' }}>
              <GhostBtn type='button' onClick={onSave} disabled={busy === 'save' || (!dirty && !!website)}>{busy === 'save' ? 'Saving…' : website ? 'Save draft' : 'Save as draft'}</GhostBtn>
              <TealBtn type='button' onClick={onPublish} disabled={!canPublish || busy === 'publish'}>{busy === 'publish' ? 'Publishing…' : 'Publish website'}</TealBtn>
              {!canPublish && <span style={{ fontSize: theme.type.bodySm.size, color: gray600 }}>{!website || dirty ? 'Save your website before publishing.' : readiness.blocker}</span>}
            </div>
          </Card>
        )}

        <div style={{ display: 'flex', justifyContent: 'space-between', gap: theme.layout.toolbarGap }}>
          <GhostBtn type='button' onClick={() => go(index - 1)} disabled={index === 0}>Back</GhostBtn>
          {index < SETUP_STEPS.length - 1 && <TealBtn type='button' onClick={() => go(index + 1)}>Next: {SETUP_STEPS[index + 1].label}</TealBtn>}
        </div>
      </section>
    </div>
  )
}
