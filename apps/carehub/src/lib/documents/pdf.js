// CareHub's binding of the shared PDF layer (packages/shared-documents/src/pdf.js): documents say CareHub.
import { documentPdfDefinition as definition, createDocumentPdf as create } from '@care-ecosystem/shared-documents/pdf.js'
import { PRODUCT } from './product.js'

export * from '@care-ecosystem/shared-documents/pdf.js'
export const documentPdfDefinition = (doc, opts = {}) => definition(doc, { product: PRODUCT, ...opts })
export const createDocumentPdf = (doc, opts = {}) => create(doc, { product: PRODUCT, ...opts })
