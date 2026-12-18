// A status pill that says which status it is. Each kind (services/commerceStatus.js) has its own icon and a spoken
// prefix, so "Paid" as a payment never reads like a step of fulfilment, and colour is never the only signal.
import { CreditCard, Truck, ClipboardList, Package, RotateCcw, Boxes, Wallet, Undo2, Send, Globe, Store } from 'lucide-react'
import { Pill } from '../../../components/ui'
import { KIND_PREFIX, statusInfo, stockState } from '../services/commerceStatus'

const ICONS = {
  payment: CreditCard, intent: CreditCard, attempt: CreditCard, fulfilment: Truck, order: ClipboardList, listing: Package,
  refund: RotateCcw, stock: Boxes, credit: Wallet, return: Undo2, payout: Send,
}
const srOnly = { position: 'absolute', width: 1, height: 1, padding: 0, margin: -1, overflow: 'hidden', clip: 'rect(0,0,0,0)', whiteSpace: 'nowrap', border: 0 }

function Body({ kind, icon: Icon, label }) {
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
      {Icon && <Icon size={11} aria-hidden strokeWidth={2.5} />}
      <span style={srOnly}>{KIND_PREFIX[kind] || kind}: </span>
      {label}
    </span>
  )
}

// kind + value from the registry; `label` overrides the wording (e.g. "Collected" for a pickup order).
export default function CommerceBadge({ kind, value, label, tone }) {
  const info = kind === 'stock' ? stockState(value) : statusInfo(kind, value)
  return <Pill type={tone || info.tone} label={<Body kind={kind} icon={ICONS[kind]} label={label || info.label} />} />
}

// Where a listing is published. One pill per channel that is on; "Not published" when none is.
export function ChannelBadges({ channels, live = true }) {
  const on = [channels?.carefind && ['carefind', 'CareFind', Store], channels?.website && ['website', 'Website', Globe]].filter(Boolean)
  if (on.length === 0) return <Pill type='gray' label={<Body kind='channel' label='Not published' />} />
  return (
    <span style={{ display: 'inline-flex', gap: 4, flexWrap: 'wrap' }}>
      {on.map(([key, label, Icon]) => (
        <Pill key={key} type={live ? (key === 'website' ? 'blue' : 'teal') : 'gray'} label={<Body kind='channel' icon={Icon} label={live ? label : `${label} (paused)`} />} />
      ))}
    </span>
  )
}
