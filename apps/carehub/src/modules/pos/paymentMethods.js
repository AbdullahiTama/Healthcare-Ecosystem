// The till's payment methods (docs/carehub/POS_PAYMENT_CONFIGURATION.md). Pure: which methods the business has, where each
// one sits, and what can be charged. No saved arrangement means the till as it always was: Cash, Transfer, POS, Split, Credit.
//
// A method: { id, builtin, name, icon, active, main, more }. A sale stores the NAME of the day (the snapshot), so renaming or
// switching off a method never changes a recorded sale; the database links the ledger row to the method's id.
import {
  Banknote, Building2, CircleDollarSign, Clock, Coins, CreditCard, Divide, DollarSign, FileText, Gift, Globe, HandCoins, Hash, Landmark, Phone,
  QrCode, Receipt, Repeat, Send, ShieldCheck, Smartphone, Ticket, Wallet,
} from 'lucide-react'

// The only icons a business can choose. The database stores the key; an unknown key draws the wallet.
export const METHOD_ICONS = Object.freeze({
  wallet: Wallet, smartphone: Smartphone, phone: Phone, hash: Hash, landmark: Landmark, building: Building2, banknote: Banknote, coins: Coins,
  'hand-coins': HandCoins, 'credit-card': CreditCard, 'qr-code': QrCode, receipt: Receipt, cheque: FileText, send: Send, globe: Globe, gift: Gift,
  ticket: Ticket, insurance: ShieldCheck, dollar: CircleDollarSign,
})
const BUILTIN_ICONS = { Cash: DollarSign, Transfer: Repeat, POS: CreditCard, Split: Divide, Credit: Clock }
export const iconFor = (m) => (m?.builtin && BUILTIN_ICONS[m.builtin]) || (Object.hasOwn(METHOD_ICONS, m?.icon || '') ? METHOD_ICONS[m.icon] : Wallet)

export const BUILTIN_METHODS = Object.freeze(['Cash', 'Transfer', 'POS', 'Split', 'Credit'])
const BUILTIN_TENDERS = ['Cash', 'Transfer', 'POS']
const RESERVED = new Set(['cash', 'transfer', 'bank transfer', 'pos', 'pos (card)', 'split', 'split payment', 'credit', 'on hold', 'none', 'nothing received',
  'unspecified', 'not recorded', 'total'])

const builtinMethod = (name, patch = {}) => ({ id: null, builtin: name, name, icon: '', active: true, main: true, more: true, ...patch })
export const defaultMethods = () => BUILTIN_METHODS.map((n) => builtinMethod(n))

// Database rows (or a saved copy of them) as methods, in order. A built-in with no row is added at the end, never lost.
export function methodsFromRows(rows) {
  if (!Array.isArray(rows) || !rows.length) return defaultMethods()
  const list = [...rows].sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0)).map((r) => (r.builtin
    ? builtinMethod(r.builtin, { id: r.id, main: !!r.show_on_main })
    : { id: r.id, builtin: null, name: r.name, icon: r.icon || 'wallet', active: r.is_active !== false, main: !!r.show_on_main, more: r.show_in_more !== false }))
  return [...list, ...BUILTIN_METHODS.filter((n) => !list.some((m) => m.builtin === n)).map((n) => builtinMethod(n, { main: false }))]
}

// What the till shows: { main, more, tenders }. Built-in methods taken off the main screen are always under More. `tenders`
// are the names money can be received by: Cash, Transfer, POS, then the business's own active methods.
export function tillMethods(methods) {
  const usable = methods.filter((m) => m.active)
  return {
    main: usable.filter((m) => m.main),
    more: usable.filter((m) => !m.main && (m.builtin || m.more)),
    tenders: [...BUILTIN_TENDERS, ...usable.filter((m) => !m.builtin && (m.main || m.more)).map((m) => m.name)],
  }
}

// What a repayment, or a payment out, offers: Cash, Transfer and POS, then the business's own methods, then anything else in `fixed`
// (Cheque, Other). An own method with the same name as a fixed one is listed once.
export function repaymentMethods(fixed, own = []) {
  const taken = new Set(own.map((m) => m.toLowerCase()))
  return [...fixed.filter((m) => BUILTIN_TENDERS.includes(m)), ...own, ...fixed.filter((m) => !BUILTIN_TENDERS.includes(m) && !taken.has(m.toLowerCase()))]
}

// The default arrangement: the five built-in methods on the main screen, the business's own ones under More.
export const restoreDefault = (methods) => [...defaultMethods().map((d) => ({ ...d, id: methods.find((m) => m.builtin === d.builtin)?.id || null })),
  ...methods.filter((m) => !m.builtin).map((m) => ({ ...m, main: false, more: true }))]

export const cleanName = (name) => String(name || '').trim().replace(/\s+/g, ' ')

// Why a name cannot be used, or ''. The database checks again, names used before included.
export function nameProblem(name, methods, index = -1) {
  const n = cleanName(name)
  if (!n) return 'Enter a name.'
  if (n.length > 40) return 'Use up to 40 characters.'
  if (RESERVED.has(n.toLowerCase())) return `"${n}" is already used by CareHub. Choose another name.`
  if (methods.some((m, i) => i !== index && m.name.toLowerCase() === n.toLowerCase())) return `You already have a method called "${n}".`
  return ''
}

export function moveMethod(methods, index, by) {
  const to = index + by
  if (to < 0 || to >= methods.length) return methods
  const next = [...methods]
  ;[next[index], next[to]] = [next[to], next[index]]
  return next
}

export const methodsPayload = (methods) => methods.map((m) => (m.builtin
  ? { builtin: m.builtin, main: m.main }
  : { ...(m.id ? { id: m.id } : {}), name: cleanName(m.name), icon: m.icon, active: m.active, main: m.main, more: m.more }))
