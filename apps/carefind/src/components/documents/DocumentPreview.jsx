// CareFind's document preview: the shared preview (packages/shared-documents/src/DocumentPreview.jsx) saying CareFind.
// The document is shown in full first; nothing prints, downloads or shares until the person chooses Print, Save PDF
// or Share.
import SharedDocumentPreview from '@care-ecosystem/shared-documents/DocumentPreview.jsx'
import { PRODUCT } from '../../lib/documents'

export default function DocumentPreview(props) {
  return <SharedDocumentPreview product={PRODUCT} {...props} />
}
