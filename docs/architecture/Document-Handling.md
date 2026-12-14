# Document handling: preview first, then Print, Save PDF or Share (Part D)

Platform Development Update, Part D, items 13 and 14. Status: **D1 built** (2026-12-14; no migration). D2 next.

## 1. The requirement

Whenever a person opens or generates a printable document, the whole document is shown on screen first, and at its
foot three clearly labelled actions: **Print** (the device's print interface, only once chosen), **Save PDF** (the PDF
saved to the device, in a chosen folder where the system allows it) and **Share** (the device's share sheet with the
PDF itself attached: WhatsApp, email and other apps). Nothing prints, downloads or disappears before a choice. This
applies across the platform (CareHub and CareFind): requisitions, demand documents, receipts and payment records,
reports, patient clinical reports and every other printable record. Receipts and requisitions are named explicitly.
It must work in the supported browsers on computers, Android and iOS.

## 2. What exists (read 2026-12-14)

The shared layer was built with the patient clinical report (Pharmacy-Clinical-Care.md §12, A5.1, released
2026-12-14): `apps/carehub/src/lib/documents/` (document model, escaped HTML, pdfmake PDF loaded on demand, Save /
Share / Print actions) and `components/documents/DocumentPreview.jsx`. Everything else still prints directly:

| Document | Where | Today |
|---|---|---|
| Sale receipt, just after the sale | `pos/POS.jsx` receipt view, "Print receipt" | ESC/POS to a paired USB thermal printer when the browser supports WebUSB, else a print window (`receiptPrint.buildReceiptHtml`) printed at once |
| Sale receipt, reprint | POS Recent tab; `pos/SaleDetailModal.jsx` (from POS, Sales report, Reports, Dashboard, Debts) | Recent: as above. Detail: a print window printed at once (never the thermal printer) |
| Receipt lookup from the QR | `pages/ReceiptPage.jsx` | A print window printed at once; the receipt is rebuilt from the row by hand (a copy of `saleToReceipt`) and ignores the business's receipt settings |
| Invoice of a held sale | POS held list; holding a sale "with invoice" | A print window printed at once (opened before saving, to avoid the pop-up blocker) |
| Subscription payment receipt | `settings/BillingHistory.jsx` → `settings/services/billing.printReceipt` | View (a modal) or Print (a print window printed at once) |
| Requisition (demand document) | `demand/Demand.jsx` `printRequisition`, button "PDF" | A print window printed at once, twice requested (an onload script and a timer). **Values are not escaped**: a supplier name, product name or note containing markup is written into a window of CareHub's own origin, where a script would run with the signed-in session |
| Skincare consultation | `consultation/consultationPrint.printConsultation` | A print window printed at once |
| ADR (pharmacovigilance) reports | `adr/exports.js` | A print window printed at once |
| Business directory and facility discovery lists | `business-directory/services/exportService.js`, `facility-discovery/export.js` | A print window / iframe printed at once |
| Admin statements | `pages/admin/AdminDashboard.jsx` → `lib/carefindhubExports.openPrintWindow` | A print window |
| Hospital result reports, discharge summary | `hospital/results/ReportDocuments.jsx`, `hospital/extended/DischargeSummary.jsx` | Print the window / the page |
| CareFind shop invoice | `carefind/src/modules/shop/OrderDetail.jsx`, `shop/invoice.js` | An HTML page opened in a tab, with "Print or save as PDF" |
| CareFind directory export | `carefind/src/modules/business-directory/services/exportService.js` | jsPDF, downloaded at once |

Not documents, and not in Part D: CSV and Excel data exports (clients, appointments, wallet, reports, templates),
calendar (.ics) files, media previews and uploads.

## 3. Plan

Three steps, each released on its own:

- **D1 — Receipts, invoices, payment records and requisitions (CareHub).** The ones the request names.
- **D2 — The other CareHub documents:** skincare consultation, ADR reports, directory and discovery lists, admin
  statements, hospital result reports and the discharge summary.
- **D3 — CareFind:** the document layer moves to a shared package (`packages/shared-documents`, built on the design
  system's components, which both apps already use) so CareFind uses the same preview and actions; then the shop
  invoice, the directory export and anything else printable there.

### D1 design

**The preview takes a prepared document.** `DocumentPreview` today takes the document model and makes its HTML and PDF
itself. A receipt is not that model: it has its own tested layout for 58 and 80 mm thermal paper, a QR code and the
business's receipt settings, and it prints to a thermal printer when one is paired. So the preview takes a prepared
document — `{ title, fileName, html, createPdf() }` and, where printing is special, `print()` — and the document model
becomes one way to prepare one (`prepareDocument(model)`). The clinical report and consultation keep working through
it unchanged.

**Receipts and invoices.**

- One pure **receipt content** function (`receiptContent(receipt, business, settings)`: header lines, receipt or
  invoice meta, item lines, totals and tax, payment or amount-due lines, refund policy, footer, the QR target). The
  existing HTML builder is rewritten to read it, guarded by its existing tests (the printed receipt must not change),
  and a new pdfmake definition reads it for the PDF: the receipt's paper width (58 or 80 mm), its height fitted to the
  content, the QR drawn by pdfmake itself (no image, works offline), the logo when it can be embedded. The ESC/POS
  builder is left as it is (hardware bytes, its own tests); bringing it onto the same content is noted as follow-up.
- One **receipt print** service: the ESC/POS-first path now inside `POS.jsx` (paired thermal printer, else the
  browser's print dialog), so Print in the preview prints the same way wherever a receipt is opened.
- Every receipt entry point opens the preview: after a sale ("View receipt"), the Recent tab, the sale detail
  (reprint), the QR lookup page, the held-sale invoice (also after holding a sale "with invoice", which no longer
  needs a pop-up opened in advance). `ReceiptPage` uses `saleToReceipt` and the business's receipt settings instead
  of its own copy.

**Subscription payment receipt.** Becomes a document of the model (A4), shown in the preview from both "View receipt"
and "Print" (one button); the print-window function goes.

**Requisition.** `requisitionDocument(requisition, brand)` (a document of the model: supplier, date, status, the lines
with quantity, unit cost and total, "no cost" where unknown, the grand total and notes), shown in the preview from the
requisition's button (renamed "View"). Every value is escaped by the model's renderer, which closes the markup
injection above; a test pins it.

**Not changed.** What is saved or charged; receipts' numbering, QR target and wording; the thermal printer pairing;
the clinical report's audit (documents outside Clinical Care are not audited, as today).

**Security.** The preview frame is sandboxed (no scripts) and its content escaped; the print window has no access
back to CareHub. The requisition injection is closed. A saved or shared PDF leaves CareHub's control by the person's
own choice, as a printed copy does today.

**Tests.** The receipt HTML tests unchanged and passing (the receipt reads the same); receipt content and PDF (58 and
80 mm, invoice, tax, payment kinds, QR, real PDF bytes); the print service (thermal printer, fallback, cancelled);
each entry point opens the preview and prints nothing until chosen; requisition document (lines, no cost, totals,
escaping); the subscription receipt document. Mutation checks on the new rules.

**Manual test plan** (after release): on a computer with a paired thermal printer (Print goes to it), without one (the
print dialog), on Android Chrome and iPhone Safari (Save PDF and Share with the PDF attached, to WhatsApp and email).

### D1 as built (2026-12-14)

| Piece | Where | Notes |
| --- | --- | --- |
| Preview takes a prepared document | `components/documents/DocumentPreview.jsx` | `prepared = { title, fileName, html, createPdf(), print?(html) }`; a `document` (the model) is prepared inside the preview, so no separate `prepareDocument` export was needed. Print shows "Printing…", and announces "Sent to the printer." or "The printer could not be used, so the print dialog was opened instead." |
| Text the PDF font cannot draw | `lib/documents/pdf.js` (`printableText`, `withPrintableText`) | Roboto has no emoji: they, their joiners and variation selectors are removed from PDF text only (₦, ×, — and · are kept). Images, QR targets and drawings are untouched. |
| Receipt content | `modules/pos/receiptPrint.js` (`receiptContent`, `receiptQrTarget`) | `buildReceiptHtml` reads it; the HTML was compared byte for byte before and after on 96 receipts (58/80 mm, invoice, tax, every payment kind, settings on and off): identical. |
| Receipt PDF | `modules/pos/receiptPdf.js` | Page the paper width (80 mm = 226.77 pt), height fitted to the content, QR drawn by pdfmake (receipts only, never on an invoice), logo only when it is an embeddable data URL. |
| Receipt print and preparation | `modules/pos/receiptDocument.js` (`printReceipt`, `prepareReceipt`) | Paired thermal printer first, else the print dialog. If the printer took part of the receipt, no second copy is printed: the person is told to check the printer. Any other printer failure falls back to the dialog and says so. |
| Receipt preview | `modules/pos/ReceiptPreview.jsx` | Loading ("Preparing the receipt"), error with "Try again", then the preview. |
| Entry points | `POS.jsx`, `SaleDetailModal.jsx`, `pages/ReceiptPage.jsx` | After a sale ("View receipt"), Recent ("Reprint"), a sale's details ("Reprint"), the held sale ("Invoice"; "Hold & show invoice" shows it after the save, so no pop-up is opened in advance), the QR lookup page ("Print, save or share"). `ReceiptPage` reads the sale with `saleToReceipt` and the business's receipt settings, draws its rows from `receiptContent` (which also ends the page's double escaping of names such as "O'Brien & Co"), and has loading, not-found, signed-out and retryable error states. |
| Requisition | `modules/demand/requisitionDocument.js`, `Demand.jsx` | A document of the model; the row's button is "View". Supplier, product and note text are escaped: the old print window's markup injection is closed. |
| Subscription receipt | `modules/settings/services/billing.js` (`subscriptionReceiptDocument`), `BillingHistory.jsx` | One "Receipt" button per payment opens the preview; `buildReceiptHtml`/`printReceipt` and the separate receipt dialog are gone. |

**Tests added or changed:** `receiptDocument.test.js` (content, PDF definition, real PDF size, print rules,
preparation), `POS.receiptPreview.test.jsx` (after a sale, Recent, sale details), `POS.holdInvoice.test.jsx`,
`pages/ReceiptPage.test.jsx`, `requisitionDocument.test.js` and the Demand page tests (escaping in the preview),
`BillingHistory.test.jsx`, `billing.test.js`, `DocumentPreview.test.jsx`, `documents.test.js`. Mutation checks on the
print rules (10/10) and the entry points (each caught) were run by hand.

**Follow-ups:** the ESC/POS bytes onto `receiptContent`; D2 and D3 as planned above.
