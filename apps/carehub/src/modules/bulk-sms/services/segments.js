// How long a message really is on the network: GSM-7 (160, or 153 per part) or Unicode (70, or 67 per part). Used by the composer
// for a live count and by the API for the count that is charged, so both always agree.
const BASIC = '@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !"#¤%&\'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà'
const EXTENDED = '^{}\\[~]|€\f' // each takes two places
const COST = new Map([...[...BASIC].map((c) => [c, 1]), ...[...EXTENDED].map((c) => [c, 2])])

// A two-place character is never split across two parts, so a part can be one place short.
function parts(widths, single, multi) {
  const total = widths.reduce((a, b) => a + b, 0)
  if (total <= single) return total === 0 ? 0 : 1
  let n = 1, used = 0
  for (const w of widths) { if (used + w > multi) { n++; used = 0 } used += w }
  return n
}

/** -> { encoding: 'gsm7'|'ucs2', characters, units, segments, unicodeCharacters } */
export function measure(text) {
  const chars = [...String(text ?? '')]
  const unicodeCharacters = [...new Set(chars.filter((c) => !COST.has(c)))]
  const encoding = unicodeCharacters.length ? 'ucs2' : 'gsm7'
  const widths = chars.map((c) => (encoding === 'gsm7' ? COST.get(c) : c.length))
  return {
    encoding, characters: chars.length, units: widths.reduce((a, b) => a + b, 0), unicodeCharacters,
    segments: encoding === 'gsm7' ? parts(widths, 160, 153) : parts(widths, 70, 67),
  }
}
