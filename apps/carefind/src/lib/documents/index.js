// CareFind's binding of the shared documents (packages/shared-documents; Part D,
// docs/architecture/Document-Handling.md): the model's helpers, and the renderers saying CareFind.
import { renderDocumentHtml as render } from '@care-ecosystem/shared-documents/html.js'
import { createDocumentPdf as create } from '@care-ecosystem/shared-documents/pdf.js'

export const PRODUCT = 'CareFind'
export * from '@care-ecosystem/shared-documents/model.js'
export const renderDocumentHtml = (doc) => render(doc, { product: PRODUCT })
export const createDocumentPdf = (doc, opts = {}) => create(doc, { product: PRODUCT, ...opts })
