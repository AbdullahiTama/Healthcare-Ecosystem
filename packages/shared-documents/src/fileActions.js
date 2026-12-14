// ── Printable documents: Save PDF, Share, Print ───────────────────────────────
// Each is started by the person's tap (browsers allow the save picker, the share sheet and a new window only then),
// so the PDF is made before the buttons are offered and nothing here waits on the network.
// Each resolves to what happened, in words the screen can say:
//   save:  'saved' (chosen folder) | 'downloaded' (the browser's downloads) | 'cancelled'
//   share: 'shared' | 'cancelled' | 'unsupported' (this browser cannot share files: save and attach instead)
//   print: 'opened' (the print dialog was asked for) | 'blocked' (a pop-up blocker stopped the window)

const PDF_TYPE = 'application/pdf'
const isAbort = (e) => e?.name === 'AbortError'

export const pdfFile = (blob, fileName) => new File([blob], fileName, { type: PDF_TYPE })

// Whether this browser can hand a PDF to the device's share sheet (Web Share with files: Android, iOS, some desktops).
export function canShareFiles(file, nav = globalThis.navigator) {
  try {
    return Boolean(nav?.share && nav?.canShare && nav.canShare({ files: [file] }))
  } catch (e) {
    return false
  }
}

// The browser's normal download: the file lands in Downloads (or the browser asks where, if set to).
export function downloadBlob(blob, fileName, { doc = globalThis.document, url = globalThis.URL } = {}) {
  const href = url.createObjectURL(blob)
  const a = doc.createElement('a')
  a.href = href
  a.download = fileName
  a.rel = 'noopener'
  a.style.display = 'none'
  doc.body.appendChild(a)
  a.click()
  a.remove()
  // Revoked later, not at once: some browsers (Safari) read the file after the click returns.
  setTimeout(() => url.revokeObjectURL(href), 60000)
}

// Save PDF: the system "Save as" where the browser offers it (choose the folder and name), else a download.
export async function savePdf(blob, fileName, { win = globalThis.window, download = downloadBlob } = {}) {
  if (typeof win?.showSaveFilePicker === 'function') {
    let handle
    try {
      handle = await win.showSaveFilePicker({ suggestedName: fileName, types: [{ description: 'PDF document', accept: { [PDF_TYPE]: ['.pdf'] } }] })
    } catch (e) {
      if (isAbort(e)) return 'cancelled'
      handle = null // not allowed here (an embedded frame, a policy): fall back to the download
    }
    if (handle) {
      const writable = await handle.createWritable()
      await writable.write(blob)
      await writable.close()
      return 'saved'
    }
  }
  download(blob, fileName)
  return 'downloaded'
}

// Share: the device's share sheet with the PDF attached (WhatsApp, email, another device and so on).
export async function sharePdf(blob, fileName, title, { nav = globalThis.navigator } = {}) {
  const file = pdfFile(blob, fileName)
  if (!canShareFiles(file, nav)) return 'unsupported'
  try {
    await nav.share({ files: [file], title })
    return 'shared'
  } catch (e) {
    if (isAbort(e)) return 'cancelled'
    throw e
  }
}

// Print: the document in its own window and the device's print dialog for it. The window is opened by the tap
// (pop-up blockers allow that) and is written by this page, so it runs nothing of its own.
export function printHtml(html, { win = globalThis.window, delayMs = 400 } = {}) {
  const w = win.open('', '_blank')
  if (!w) return 'blocked'
  try { w.opener = null } catch (e) { /* not writable in every browser */ }
  w.document.open()
  w.document.write(html)
  w.document.close()
  // Images (the logo, signatures) load before the dialog takes its snapshot of the page.
  setTimeout(() => { w.focus(); w.print() }, delayMs)
  return 'opened'
}
