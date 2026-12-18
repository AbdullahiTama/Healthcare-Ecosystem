// Shows a template with the business's own content before it is applied, and says what changes: nothing typed is
// deleted, sections the template does not have are kept in the draft but not shown, the colours follow the template
// only while they are still the old template's defaults. Applying changes the draft on screen; it is saved with the
// rest of the edits and goes public only when the website is published again.
import { Modal, GhostBtn, TealBtn } from '../../../components/ui'
import { SECTION_LABELS } from '@care-ecosystem/shared-website'
import { theme } from '../../../styles/theme'
import SitePreview from './SitePreview'
import { applyTemplateToContent, templateChangeSummary } from '../services/readiness'

const { gray600 } = theme

const listOf = (keys) => keys.map((s) => (SECTION_LABELS[s] || s).toLowerCase()).join(', ')

export default function ApplyTemplateDialog({ show, templateKey, templateLabel, currentTemplate, content, business, catalogue, commerceEnabled, onApply, onClose }) {
  if (!show || !templateKey) return null
  const isCurrent = templateKey === currentTemplate
  const next = isCurrent ? content : applyTemplateToContent(content, currentTemplate, templateKey)
  const { added, hidden } = templateChangeSummary(currentTemplate, templateKey)
  return (
    <Modal show={show} onClose={onClose} title={`${templateLabel || templateKey} template`} size='lg'
      footer={(
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, flexWrap: 'wrap' }}>
          <GhostBtn type='button' onClick={onClose}>{isCurrent ? 'Close' : 'Keep my current design'}</GhostBtn>
          {!isCurrent && <TealBtn type='button' onClick={() => onApply(templateKey)}>Use this template</TealBtn>}
        </div>
      )}>
      <div style={{ display: 'grid', gap: 12 }}>
        {isCurrent ? (
          <p style={{ margin: 0, fontSize: 13, color: gray600 }}>This is the template you are using now.</p>
        ) : (
          <ul style={{ margin: 0, paddingLeft: 18, fontSize: 13, color: gray600, display: 'grid', gap: 4 }}>
            <li>Your text, images, contact details and products are kept.</li>
            {added.length > 0 && <li>Adds: {listOf(added)}. Fill them in under Design and content.</li>}
            {hidden.length > 0 && <li>Not shown with this template: {listOf(hidden)}. Their content stays saved and comes back if you switch again.</li>}
            <li>Nothing goes public until you save and publish.</li>
          </ul>
        )}
        <SitePreview template={templateKey} content={next} business={business} catalogue={catalogue} commerceEnabled={commerceEnabled}
          note='Your content in this template.' maxHeight='55vh' />
      </div>
    </Modal>
  )
}
