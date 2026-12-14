# Document handling: preview first, then Print, Save PDF or Share (Part D)

Platform Development Update, Part D, items 13 and 14. Status: **D1 released** (2026-12-14, commit 55180b2; no migration). **D2a released** (2026-12-14: skincare consultation, ADR documents; no migration). **D2b released** (2026-12-14: lists, statements, sales report, discharge summary; no migration). **D3 released** (2026-12-14: shared package, CareFind invoice and directory PDF; no migration). Part D complete.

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

### D2 design (2026-12-14)

Read before planning: `consultation/consultationPrint.js`, `adr/exports.js` and its four callers,
`business-directory/services/exportService.js`, `facility-discovery/export.js`, `lib/carefindhubExports.js` with
`AdminDashboard.jsx`, `hospital/results/ReportDocuments.jsx`, `hospital/extended/DischargeSummary.jsx`.

**Found while reading:**

- `buildAnalyticsHtml` (ADR analytics) does not escape the organisation name, the filter and period labels or the
  reaction terms, and writes them into a window of CareHub's own origin (the same class of problem the requisition had).
- The admin statement carries `<script>window.print()</script>` and, when the pop-up is blocked, silently downloads a
  CSV whose cells are not quoted (a description with a comma shifts the columns; a formula is not neutralised).
- The discharge summary's Print calls `window.print()` on the whole app page: the navigation, buttons and the
  addendum form print with it.
- Every one prints at once, with no preview, and none can be saved as a real PDF or shared.

**Design.** Each becomes a document of the shared model (lib/documents/model.js) built by a pure function next to the
data it describes, and its button opens `DocumentPreview`. The model gains one option, `orientation: 'landscape'`,
for the wide lists (the HTML page and the PDF both turn).

| Document | Builder | Entry point(s) |
| --- | --- | --- |
| Skincare consultation | `skincareConsultationDocument(c, brand)` in `consultation/consultationDocument.js`, beside the pharmacy one | Consultations ("Export PDF" becomes "View"), Clinical Care's consultation detail (already a preview for pharmacy) |
| ADR case | `adrCaseDocument(bundle)` with `adrCaseBlocks` in `adr/exports.js` | Report page, PV case detail, admin case (its review frame also renders this document, so the case reads the same on screen and on paper) |
| ADR bulk export | `adrBulkDocument({ cases, filtersLabel, orgName, cap })` (same 200-case cap and truncation note) | Own reports list, PV Tracker, admin compliance |
| PV analytics | `adrAnalyticsDocument({ figures, … })` (escaping fixed) | PV Tracker |
| Business directory list | `directoryListDocument(rows, { title, subtitle })`, landscape | Business Directory, "PDF" |
| Facility discovery list | `facilityListDocument(facilities, filters)`, landscape, with the source attribution | Facility Discovery, "PDF" |
| Admin statement | `statementDocument(entity, lines)` (running balance) | Admin dashboard statement; the unquoted CSV fallback goes |
| Discharge summary (signed) | `dischargeSummaryDocument(summary, brand)` (diagnoses, procedures, referrals, follow-up, course, instructions, medicines, addenda; signed by and when) | Signed discharge summary, "Print" becomes "View" |
| Client account statement | `clients/clientStatementExport.js` (found while building D2: it prints through the directory's `printAsPdf`) | Client account |
| Sales report | `pos/salesReportExport.js` (same) | Sales report |
| Representative statement and transaction register | `representatives/services/statementExport.js` (same) | Rep statement, Transaction register |

**Released in two parts.** D2a: the skincare consultation and the ADR documents. D2b: the directory and discovery
lists, the admin statement, the client statement, the sales report, the representative statement and register, and
the discharge summary (the four statements and reports above were found while building D2a: they print through the
directory's `printAsPdf`, not `window.open` directly, so the first inventory missed them; a search for every print
path now finds no others).

**Audit.** Every ADR document export (the Hub's report page and combined export, the PV Tracker's case, combined and
analytics documents, the admin console's case and combined documents) today records an `exported` event on each case
when the print window opens. It is now recorded when the document is printed, saved or shared (the preview's
`onAction`), with the step (`printed`, `saved`, `shared`) in the event's metadata, so the record says what actually left
CareHub; each step is recorded. The admin console still writes its `export_logs` row, with the reason, before the
document is shown. File downloads (E2B XML, CSV) are recorded as before. Nothing else is audited today and nothing new
is added.

**Not changed: issued hospital result reports.** These are stored HTML, fingerprinted at issue, shown in a sandboxed
frame first, and every print is recorded before it prints (print, then reprint). Making a PDF of them would mean either
rebuilding them from the data (which their design forbids: "printed exactly as issued") or drawing the stored HTML as
an image. They keep "Print / Save as PDF" through the browser. **Owner decision, 2026-12-14: keep browser printing for issued
hospital reports.**

**Large lists.** A directory or facility export can hold thousands of rows. The preview is HTML (fast); the PDF is made
when the preview opens, as for every document, and shows "Preparing the PDF…" until it is ready. The CSV and Excel
exports remain the way to take the full data elsewhere.

**Tests.** Each builder: what it shows, empty values left out, escaping of typed text (supplier-style malicious names in
ADR fields, directory names, statement descriptions, the analytics terms). Each entry point: opens the preview, prints
nothing until chosen, Save PDF file name. Admin: the export event is recorded on save, print and share, not on opening.
Landscape: the PDF definition's orientation and the HTML page rule. Removed print-window functions have their tests
replaced by the builders' tests.

### D2a as built (2026-12-14)

| Piece | Where | Notes |
| --- | --- | --- |
| Landscape documents | `lib/documents/pdf.js`, `html.js`, `model.js` | `orientation: 'landscape'`: the PDF page turns and the header rule runs its width; the HTML page gets `@page{size:A4 landscape}`. For the wide lists of D2b. |
| Skincare consultation | `consultation/consultationDocument.js` (`skincareConsultationDocument`) | Consultations' "Print, save or share" and Clinical Care's consultation detail open it. No audit row for skincare records, as before; pharmacy records keep theirs. `consultationPrint.js` and its print window are gone. |
| ADR case, combined export, PV analytics | `adr/documents.js` (`adrCaseDocument`, `adrBulkDocument`, `adrAnalyticsDocument`, `BULK_PDF_CAP`) | Report page, PV case detail, own-reports list, PV Tracker (combined and analytics), admin compliance (case and combined). The admin console's on-screen case frame renders the same document. `exports.js` keeps the E2B XML and CSV only; its print-window builders and `openPrintView` are gone. The analytics report's unescaped text is fixed. |
| Audit on the step | every ADR document entry point | The `exported` case event is written when the document is printed, saved or shared, with `step`; the admin `export_logs` row (with its reason) is still written before the document is shown. |

**Tests:** `consultationDocument.test.js`, `Consultation.document.test.jsx` (both screens; skincare not audited, pharmacy
audited), `adr/documents.test.js` (escaping of analytics text, empty sections, numbering, cap), `exports.test.js` (the
earlier NAFDAC assertions now run on the documents), `AdrReportsList.document.test.jsx` and `AdrReportsAdmin.test.jsx`
(shown first; recorded on save or print, not on opening), `documents.test.js` (landscape). Mutation checks by hand:
skincare audit guard, record-on-open, landscape rule — each caught.

### D2b as built (2026-12-14)

The table model gained two options used by every statement and list: `align` (per column, `'right'` for amounts; the
HTML cell gets `class="r"`, the PDF cell `alignment: 'right'`) and `widths` (PDF column widths). Cells keep their line
breaks (`white-space: pre-line`), so a second line (who recorded an entry, a territory, a medicine's source) reads as
it does on screen.

| Document | Builder | Entry point | Notes |
| --- | --- | --- | --- |
| Client account statement | `clients/clientStatementExport.js` (`clientStatementDocument`) | Client account, "Print, save or share" | Summary or detailed, as chosen on screen; opening and closing balance rows in the transactions table. |
| Sales report | `pos/salesReportExport.js` (`salesReportDocument`), landscape | Sales report, "Print, save or share" | The same filtered rows as the screen and the Excel file; the estimate warning when figures are estimated; still no cost, profit or margin. Printing was not audited and is not now (the Excel export keeps its audit row). |
| Representative statement | `representatives/services/statementExport.js` (`statementDocument`) | Rep statement, "Print, save or share" | Summary or detailed view; who recorded and approved each entry under its description. |
| Transaction register | same file (`registerDocument`), landscape | Transaction register, "Print, save or share" | Every matching entry (read in chunks, as the spreadsheet), not just the page shown; pending and rejected entries listed, not counted; the "first rows only" warning when the register is capped. A failure to read every entry now shows an alert (it was only logged). |
| Business directory list | `business-directory/services/exportService.js` (`directoryListDocument`), landscape | Business Directory, "PDF" | `exportRows` makes files only (CSV, Excel, JSON); `buildPrintHtml` and `printAsPdf` are gone. |
| Facility discovery list | `facility-discovery/export.js` (`facilityListDocument`), landscape | Facility Discovery, "PDF" | Criteria and count in the subject; the source attribution is part of the document. `buildPdfHtml`, `exportToPDF` and the unused `exportWithBackground` are gone. |
| Admin ledger statement | `lib/carefindhubExports.js` (`ledgerStatementDocument`, `withRunningBalance`) | Admin dashboard, Ledger, "Print, save or share" | The running balance is one function for the screen, the CSV and the document; closing balance stated. `buildStatementHtml` (with its `<script>window.print()</script>`), `openPrintWindow` and the unquoted CSV fallback are gone. The consolidated "Bulk export" CSV now goes through `toCsv` (quoted, formula-like text opens as text). |
| Discharge summary | `hospital/services/extended.js` (`dischargeSummaryDocument(summary, { admission, brand })`) | Signed discharge summary, "Print, save or share" | The summary row does not name the patient, so the admission supplies patient, visit, ward and bed, admission and discharge dates, destination and attending; the facility comes from the business. Diagnoses, procedures, referrals, follow-up, course, instructions, medicines with decisions and reasons, addenda and corrections, signed by and when. Replaces `window.print()` of the whole app page. |

**Security.** Each list and statement was a raw HTML string in a print window of CareHub's own origin; each is now a
document whose every value is escaped and shown in a sandboxed frame (no scripts). The admin statement's embedded
script is gone. Nothing new is stored and no permission changes: each document is built from data the screen already
holds for that user.

**Tests:** `documents.test.js` (alignment and widths), `clientStatementExport.test.js`, `Clients.account.test.jsx`,
`salesReportExport.test.js`, `SalesReport.test.jsx`, `ledger.test.js`, `RepStatement.document.test.jsx`,
`TransactionRegister.paging.test.jsx` (the document holds all 450 entries), `exportService.test.js`,
`platformMode.test.jsx` (directory PDF), `facility-discovery/export.test.js`, `FacilityDiscovery.document.test.jsx`,
`carefindhubExports.test.js`, `LedgerUnifiedPanel.document.test.jsx` (statement and the quoted bulk CSV),
`extended.test.js` and `ExtendedServices.test.jsx` (discharge summary). Each entry point: shown first, nothing printed
until chosen, Save PDF file name. Mutation checks by hand: the statement view ignored, the discharge summary without
its admission — each caught. A search for `window.print`, `document.write`, `printAsPdf` and `openPrintWindow` now
finds only the preview's own print action; the issued hospital result reports are unchanged (above).

### D3 design (2026-12-14)

Read before planning: `carehub/src/lib/documents/*`, `components/documents/DocumentPreview.jsx`, the design system's
`Modal` and `Button` (CareHub's `Modal`, `TealBtn` and `GhostBtn` are these), how both apps reach
`packages/design-system` (a Vite and Vitest alias to its source; there is no root `node_modules`), and every print or
PDF path in CareFind (`window.print`, `document.write`, jsPDF, HTML blobs opened in a tab).

**CareFind has two documents:**

- **Shop order invoice** (`shop/invoice.js`, `OrderDetail.jsx` "Invoice"): an HTML page opened from a `blob:` URL in a
  new tab, with an inline `onclick="window.print()"` button. A `blob:` page runs with CareFind's origin; every value is
  escaped today, but the page is still a script-capable document of the app's origin, and it can't be saved as a real
  PDF or shared.
- **Business directory export, PDF** (`business-directory/services/exportService.js` `toPDF`, `BusinessListTab.jsx`):
  jsPDF and jspdf-autotable, downloaded at once with no preview.

Everything else that downloads in CareFind is a CSV, a spreadsheet, a calendar file or media.

**Design.**

1. **`packages/shared-documents`** holds the product-neutral layer moved from CareHub: `model.js`, `html.js`, `pdf.js`,
   `fileActions.js`, `escape.js` and `DocumentPreview.jsx` (on the design system's `Modal` and `Button`). It names no
   product: the footer ("Generated by …"), the PDF's author and creator, and the preview's pop-up message take the
   product name as an option.
2. **Each app binds its name** in a thin layer: CareHub's `lib/documents/*.js` and `components/documents/DocumentPreview.jsx`
   re-export the package with `product: 'CareHub'` (so CareHub's sixty-odd import sites and their tests are unchanged);
   CareFind gets the same two files with `product: 'CareFind'`. A document can never carry the other app's name by
   omission. CareHub's `lib/escape.js` re-exports the package's `esc` (one escaping function).
3. **Resolution** follows the design system: an alias `@care-ecosystem/shared-documents` to the package's `src` in both
   apps' Vite and Vitest configs; the package's `react`, `lucide-react` and `pdfmake` imports resolve to the app's own.
   CareFind gains `pdfmake` (lazy chunk, as in CareHub) and drops `jspdf` and `jspdf-autotable` (no other use).
4. **CareFind invoice**: `invoiceDocument(order)` on the model (order, date, status; customer; items with right-aligned
   amounts; subtotal, fees, delivery, discount, total; payment status and reference; the footer lines). "Invoice" opens
   the preview; the `blob:` page and its inline script go.
5. **CareFind directory PDF**: `directoryListDocument(businesses, { fields, referenceLocation, title })`, landscape,
   with the same fields and labels the CSV and Excel use (`transformForExport`). "Export as PDF" opens the preview.
6. **Tests**: the package is tested from CareHub's suite (as today; the files move with their tests' imports pointed at
   the bindings), plus CareFind: the invoice builder (escaping, amounts, optional rows), the directory document, and
   both entry points (shown first, nothing printed or downloaded until chosen, Save PDF file name, "CareFind" footer).
   The package itself has no `node_modules`, so its tests run from the apps.

### D3 as built (2026-12-14)

| Piece | Where | Notes |
| --- | --- | --- |
| Shared package | `packages/shared-documents/src` (`model.js`, `html.js`, `pdf.js`, `fileActions.js`, `escape.js`, `DocumentPreview.jsx`, `index.js`) | Moved from CareHub with their history (`git mv`). Names no product: `renderDocumentHtml(doc, { product })`, `documentPdfDefinition` and `createDocumentPdf` take `product`, the preview a `product` prop; `footerLine` (model) is the one place the footer is written. The pop-up message says "this site". The preview uses the design system's `Modal` and `Button` directly. |
| Resolution | both apps' `vite.config.js` and `vitest.config.js` | Alias `@care-ecosystem/shared-documents` to the package's `src`, as for the design system; `resolve.dedupe: ['pdfmake']` so the package's lazy `pdfmake` import resolves to the app's own copy (the package has no `node_modules`; `react` is deduped by the React plugin and `lucide-react` was already aliased). pdfmake stays a separate lazy chunk in both builds. |
| CareHub binding | `lib/documents/{product,model,html,pdf,fileActions}.js`, `lib/escape.js`, `components/documents/DocumentPreview.jsx` | Re-exports with `product: 'CareHub'`; every import site and test unchanged. |
| CareFind binding | `lib/documents/index.js`, `components/documents/DocumentPreview.jsx` | `product: 'CareFind'`. `pdfmake` added; `jspdf` and `jspdf-autotable` removed (no other use). |
| Shop invoice | `shop/invoice.js` (`invoiceDocument`), `OrderDetail.jsx` "Invoice" | Order, date and status; customer (empty fields left out); items with right-aligned amounts; subtotal, fulfilment fee, delivery (a fee, Pickup, Free or To be quoted), discount, total; payment status and Paystack reference; the support and "computer-generated" lines. Replaces the `blob:` page of CareFind's origin and its inline `onclick` script. |
| Directory PDF | `business-directory/services/exportService.js` (`directoryListDocument`), `BusinessListTab.jsx` "Export as PDF" | Landscape, the same fields and labels as the CSV and Excel files. `toPDF` is gone; `exportBusinesses` makes files only (CSV, Excel, JSON). |

**Security.** The invoice no longer opens as a script-capable page of CareFind's origin; both CareFind documents are
shown in the sandboxed frame with every value escaped. Nothing new is stored or sent; no permission changes.

**CI.** Both app workflows already run on any change under `packages/**`, and the package's code is tested from both
apps' suites (it has no `node_modules` of its own, so it is not in the shared-packages workflow's matrix). CareFind's
audit gate passes with pdfmake added.

**Tests:** CareHub: `documents.test.js` (the package names no product unless told; CareHub's binding says CareHub; a
document's own footer wins) and the unchanged suite (475 files, 4,969 tests). CareFind: `invoice.test.js` (the earlier
escaping, discount, delivery and subtotal checks now run on the document), `OrderDetail.invoice.test.jsx` (shown first,
no new tab or blob, Save PDF file name), `directoryDocument.test.jsx` (fields, escaping, landscape, empty, no PDF from
the file export, Export as PDF shows first). Mutation check: CareFind's binding set to the other product name — three
tests fail.

