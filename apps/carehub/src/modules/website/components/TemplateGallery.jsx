// The website templates as cards, the ones made for this kind of business first. Choosing a card is a radio choice;
// "Preview" opens the template with the business's own content before anything changes (ApplyTemplateDialog).
import { Eye } from 'lucide-react'
import { DEFAULT_COLORS, SECTION_LABELS, TEMPLATE_SECTIONS, suggestTemplate } from '@care-ecosystem/shared-website'
import { theme } from '../../../styles/theme'
import { GhostBtn, Pill } from '../../../components/ui'
import { orderTemplates } from '../services/readiness'

const { gray600, gray500, border, tealDeep, tealMist } = theme

// The registry when website_templates is unavailable: every template the shared renderer knows.
const FALLBACK = Object.keys(TEMPLATE_SECTIONS).map((key) => ({ key, label: key[0].toUpperCase() + key.slice(1), description: '', business_types: [] }))

export default function TemplateGallery({ templates, value, businessType, onChoose, onPreview, disabled }) {
  const list = orderTemplates(templates?.length ? templates : FALLBACK, businessType, suggestTemplate(businessType))
  return (
    <div role='radiogroup' aria-label='Template' style={{ display: 'grid', gap: 12, gridTemplateColumns: 'repeat(auto-fill, minmax(230px, 1fr))' }}>
      {list.map((t) => {
        const selected = value === t.key
        const colors = DEFAULT_COLORS[t.key] || DEFAULT_COLORS.general
        const sections = (t.sections?.length ? t.sections : TEMPLATE_SECTIONS[t.key] || []).filter((s) => s !== 'hero' && s !== 'contact')
        return (
          <div key={t.key} style={{ display: 'flex', flexDirection: 'column', borderRadius: 12, overflow: 'hidden', border: `2px solid ${selected ? tealDeep : border}`, background: selected ? tealMist : '#fff' }}>
            {/* the template's colours as it starts; decoration only, the name and sections carry the meaning */}
            <div aria-hidden style={{ height: 44, display: 'flex' }}>
              <span style={{ flex: 3, background: colors.primaryColor }} />
              <span style={{ flex: 1, background: colors.accentColor }} />
            </div>
            <label style={{ display: 'block', padding: '12px 12px 6px', cursor: disabled ? 'default' : 'pointer' }}>
              <span style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <input type='radio' name='website-template' value={t.key} checked={selected} disabled={disabled} onChange={() => onChoose(t.key)} />
                <strong style={{ fontSize: 14 }}>{t.label}</strong>
                {t.recommended && <Pill label='Recommended for you' type='teal' />}
              </span>
              {t.description && <span style={{ display: 'block', fontSize: 12, color: gray600, marginTop: 6 }}>{t.description}</span>}
              {sections.length > 0 && (
                <span style={{ display: 'block', fontSize: 12, color: gray500, marginTop: 6 }}>
                  Includes {sections.slice(0, 5).map((s) => SECTION_LABELS[s] || s).join(', ').toLowerCase()}{sections.length > 5 ? ' and more' : ''}.
                </span>
              )}
            </label>
            {onPreview && (
              <div style={{ padding: '0 12px 12px', marginTop: 'auto' }}>
                <GhostBtn type='button' onClick={() => onPreview(t.key)} aria-label={`Preview the ${t.label} template`} style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                  <Eye size={14} aria-hidden /> Preview
                </GhostBtn>
              </div>
            )}
          </div>
        )
      })}
    </div>
  )
}
