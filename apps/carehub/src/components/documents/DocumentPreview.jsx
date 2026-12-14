// CareHub's document preview: the shared preview (packages/shared-documents/src/DocumentPreview.jsx) saying CareHub.
import SharedDocumentPreview from '@care-ecosystem/shared-documents/DocumentPreview.jsx'
import { PRODUCT } from '../../lib/documents/product.js'

export default function DocumentPreview(props) {
  return <SharedDocumentPreview product={PRODUCT} {...props} />
}
