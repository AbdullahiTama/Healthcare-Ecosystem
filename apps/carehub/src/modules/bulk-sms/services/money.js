// Money is whole kobo everywhere; naira exist only on screen and in what people type.
export function formatKobo(kobo) {
  const n = Number(kobo ?? 0)
  const abs = Math.abs(n)
  const fraction = abs % 100
  return `${n < 0 ? '-' : ''}₦${Math.floor(abs / 100).toLocaleString('en-NG')}${fraction ? '.' + String(fraction).padStart(2, '0') : ''}`
}
/** "1,250.50" -> 125050; null when it is not an amount. No floating point. */
export function parseNaira(text) {
  const m = /^(-?)(\d{1,10})(?:\.(\d{1,2}))?$/.exec(String(text ?? '').replace(/[,\s₦]/g, ''))
  return m ? (m[1] ? -1 : 1) * (Number(m[2]) * 100 + Number((m[3] || '0').padEnd(2, '0'))) : null
}
