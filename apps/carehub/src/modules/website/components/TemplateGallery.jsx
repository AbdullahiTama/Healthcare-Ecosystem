// The website template gallery: browse, search and filter CareHub's templates, preview one at full size on desktop,
// tablet and mobile with this business's own content, then apply it. Templates are data (shared-website designs.js);
// every one renders through the same layouts and sections, so a preview here is what the public site will show.
import { useMemo, useState } from 'react'
import { Eye, Check, Sparkles } from 'lucide-react'
import {
  DESIGN_CATEGORIES, DESIGN_STYLES, TEMPLATE_SECTIONS, WEBSITE_DESIGNS, applyDesign, categoryLabel, designCategoryFor, filterDesigns,
  sampleFill, styleLabel, SHAPE_LABELS, TYPOGRAPHY_LABELS,
} from '@care-ecosystem/shared-website'
import { theme } from '../../../styles/theme'
import { Button, Card, Empty, Input, Modal, Pill, Select, Toggle } from '../../../components/ui'
import TemplateThumbnail from './TemplateThumbnail'
import SitePreview from './SitePreview'
import ApplyTemplateDialog from './ApplyTemplateDialog'

const { border, gray600, textDark, tealDeep, tealMist } = theme

function TemplateCard({ design, current, recommended, onPreview, onApply }) {
  const titleId = `tpl-${design.id}-name`
  return (
    <li style={{ listStyle: 'none' }}>
      <article aria-labelledby={titleId} style={{ height: '100%', display: 'flex', flexDirection: 'column', background: theme.cardBg, border: `${current ? 2 : 1}px solid ${current ? tealDeep : border}`, borderRadius: theme.radius.lg, overflow: 'hidden', boxShadow: theme.elevation[1] }}>
        <button type='button' onClick={onPreview} aria-label={`Preview ${design.name}`} className='ds-btn'
          style={{ display: 'block', padding: 0, border: 'none', borderBottom: `1px solid ${border}`, background: 'white', cursor: 'zoom-in', aspectRatio: '16 / 10', overflow: 'hidden' }}>
          <TemplateThumbnail design={design} />
        </button>
        <div style={{ padding: theme.layout.panelPadding.default, display: 'flex', flexDirection: 'column', gap: theme.space[4], flex: 1 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: theme.space[4], flexWrap: 'wrap' }}>
            <h3 id={titleId} style={{ margin: 0, fontSize: theme.type.h3.size, fontWeight: theme.type.h3.weight, lineHeight: theme.type.h3.lineHeight, color: textDark }}>{design.name}</h3>
            {current && <Pill label='Current' type='teal' />}
            {!current && recommended && <Pill label='Suits your business' type='blue' />}
          </div>
          <p style={{ margin: 0, fontSize: theme.type.bodySm.size, fontWeight: 600, color: gray600 }}>
            {categoryLabel(design.category)} · {design.styles.map(styleLabel).join(', ')}
          </p>
          <p style={{ margin: 0, fontSize: theme.type.body.size, lineHeight: theme.type.body.lineHeight, color: textDark }}>{design.description}</p>
          <p style={{ margin: 0, fontSize: theme.type.bodySm.size, color: gray600 }}>Good for: {design.useCases.join(' · ')}</p>
          <div style={{ display: 'flex', gap: theme.space[4], marginTop: 'auto', paddingTop: theme.space[4], flexWrap: 'wrap' }}>
            <Button variant='ghost' size='sm' leftIcon={<Eye size={15} aria-hidden='true' />} onClick={onPreview}>Preview</Button>
            <Button variant='primary' size='sm' leftIcon={current ? <Check size={15} aria-hidden='true' /> : null} onClick={onApply} aria-label={`Use ${design.name}`}>
              {current ? 'Apply again' : 'Use template'}
            </Button>
          </div>
        </div>
      </article>
    </li>
  )
}

export default function TemplateGallery({ businessType, template, content, business, catalogue, ctx, dirty, onApply }) {
  const [query, setQuery] = useState('')
  const [category, setCategory] = useState('')
  const [style, setStyle] = useState('')
  const [previewing, setPreviewing] = useState(null)
  const [previewSamples, setPreviewSamples] = useState(false)
  const [device, setDevice] = useState('desktop')
  const [confirming, setConfirming] = useState(null)
  const [applying, setApplying] = useState({ busy: false, error: '' })

  const recommendedCategory = designCategoryFor(businessType)
  const currentPreset = content.design?.preset || ''
  const results = useMemo(() => {
    const list = filterDesigns({ query, category, style })
    // Templates for this kind of business first, the rest in their usual order.
    return [...list.filter((d) => d.category === recommendedCategory), ...list.filter((d) => d.category !== recommendedCategory)]
  }, [query, category, style, recommendedCategory])

  const sectionsFor = (d) => TEMPLATE_SECTIONS[d.layout] || TEMPLATE_SECTIONS.general
  const previewFill = previewing ? sampleFill(content, previewing, sectionsFor(previewing)) : {}
  const previewResult = previewing
    ? applyDesign({ template, content, design: previewing, useColors: true, addSamples: previewSamples, sections: sectionsFor(previewing) })
    : null

  const openPreview = (d) => { setPreviewing(d); setPreviewSamples(false); setDevice('desktop') }
  const startApply = (d, samples = false) => { setConfirming({ design: d, samples }); setApplying({ busy: false, error: '' }) }
  const confirmApply = async (options) => {
    setApplying({ busy: true, error: '' })
    try {
      await onApply(confirming.design, options)
      setApplying({ busy: false, error: '' })
      setConfirming(null)
      setPreviewing(null)
    } catch (e) {
      setApplying({ busy: false, error: e?.message || 'The template could not be applied. Your website was not changed.' })
    }
  }
  const clearFilters = () => { setQuery(''); setCategory(''); setStyle('') }

  return (
    <div style={{ display: 'grid', gap: theme.layout.stackGap }}>
      <Card style={{ padding: theme.layout.panelPadding.default }}>
        <div role='search' aria-label='Templates' style={{ display: 'grid', gap: theme.layout.toolbarGap, gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 200px), 1fr))', alignItems: 'end' }}>
          <Input id='template-search' label='Search templates' value={query} onChange={setQuery} placeholder='e.g. clinic, bold, appointments' type='search' />
          <Select id='template-category' label='Business' value={category} onChange={setCategory} placeholder='All businesses' options={DESIGN_CATEGORIES.map((c) => ({ value: c.id, label: c.label }))} />
          <Select id='template-style' label='Style' value={style} onChange={setStyle} placeholder='All styles' options={DESIGN_STYLES.map((s) => ({ value: s.id, label: s.label }))} />
        </div>
        <p role='status' style={{ margin: `${theme.space[6]}px 0 0`, fontSize: theme.type.bodySm.size, color: gray600 }}>
          {results.length} of {WEBSITE_DESIGNS.length} templates{(query || category || style) ? ' match your filters' : ''}
          {(query || category || style) && <> · <button type='button' onClick={clearFilters} style={{ border: 'none', background: 'none', padding: 0, color: tealDeep, fontWeight: 700, cursor: 'pointer', fontSize: 'inherit', textDecoration: 'underline' }}>Clear filters</button></>}
        </p>
      </Card>

      {results.length === 0 ? (
        <Card><Empty icon={<Sparkles size={36} color={theme.gray400} aria-hidden='true' />} title='No templates match' description='Try another word, or clear the business and style filters.' action='Clear filters' onAction={clearFilters} /></Card>
      ) : (
        <ul role='list' aria-label='Website templates' style={{ margin: 0, padding: 0, display: 'grid', gap: theme.layout.stackGap, gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 260px), 1fr))' }}>
          {results.map((d) => (
            <TemplateCard key={d.id} design={d} current={d.id === currentPreset} recommended={d.category === recommendedCategory}
              onPreview={() => openPreview(d)} onApply={() => startApply(d)} />
          ))}
        </ul>
      )}

      <Modal show={!!previewing && !confirming} onClose={() => setPreviewing(null)} size='full' title={previewing ? `Preview: ${previewing.name}` : ''} footer={previewing && (
        <>
          <Button variant='ghost' size='md' onClick={() => setPreviewing(null)}>Close</Button>
          <span style={{ flex: 1 }} />
          <Button variant='primary' size='md' onClick={() => startApply(previewing, previewSamples)}>Use this template</Button>
        </>
      )}>
        {previewing && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: theme.space[6], flex: 1, minHeight: 0 }}>
            <div style={{ display: 'flex', gap: theme.space[8], flexWrap: 'wrap', alignItems: 'flex-start', justifyContent: 'space-between' }}>
              <div style={{ maxWidth: 680 }}>
                <p style={{ margin: 0, fontSize: theme.type.bodySm.size, fontWeight: 600, color: gray600 }}>{categoryLabel(previewing.category)} · {previewing.styles.map(styleLabel).join(', ')}</p>
                <p style={{ margin: `${theme.space[2]}px 0 0`, fontSize: theme.type.body.size, color: textDark, lineHeight: 1.5 }}>{previewing.description}</p>
                <p style={{ margin: `${theme.space[2]}px 0 0`, fontSize: theme.type.bodySm.size, color: gray600 }}>
                  {TYPOGRAPHY_LABELS[previewing.design.typography]} · {SHAPE_LABELS[previewing.design.shape]} · shown with your own content, colours from the template
                </p>
              </div>
              {Object.keys(previewFill).length > 0 && (
                <div style={{ minWidth: 260, padding: `0 ${theme.space[6]}px`, background: tealMist, borderRadius: theme.radius.md }}>
                  <Toggle label='Show sample text in empty sections' desc='Applying keeps the same choice.' value={previewSamples} onChange={setPreviewSamples} />
                </div>
              )}
            </div>
            <SitePreview title={`${previewing.name} preview`} template={previewResult.template} content={previewResult.content} business={business}
              catalogue={catalogue} ctx={ctx} height='100%' device={device} onDeviceChange={setDevice} />
          </div>
        )}
      </Modal>

      {confirming && (
        <ApplyTemplateDialog design={confirming.design} template={template} content={content} sections={sectionsFor(confirming.design)} dirty={dirty}
          initialSamples={confirming.samples} busy={applying.busy} error={applying.error}
          onCancel={() => { if (!applying.busy) setConfirming(null) }} onConfirm={confirmApply} />
      )}
    </div>
  )
}
