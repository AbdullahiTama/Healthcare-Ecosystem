// CareHub's binding of the shared HTML renderer (packages/shared-documents/src/html.js): documents say CareHub.
import { renderDocumentHtml as render } from '@care-ecosystem/shared-documents/html.js'
import { PRODUCT } from './product.js'

export * from '@care-ecosystem/shared-documents/html.js'
export const renderDocumentHtml = (doc) => render(doc, { product: PRODUCT })
