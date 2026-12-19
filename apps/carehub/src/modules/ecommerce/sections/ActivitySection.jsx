// Commerce > Activity: what happened in the online store, newest first, from records the system already keeps.
import { useEffect, useState } from 'react'
import { ShoppingBag, CreditCard, RotateCcw, Package, Globe, Send, Activity } from 'lucide-react'
import { theme } from '../../../styles/theme'
import { SectionCard, ActivityList, Sel, GhostBtn, Loading, ErrorState } from '../../../components/ui'
import { ACTIVITY_GROUPS, activityEntry } from '../services/commerceActivity'
import { MIGRATION } from '../repositories/commercePayments'

const ICONS = { orders: ShoppingBag, payments: CreditCard, refunds: RotateCcw, products: Package, website: Globe, payouts: Send, all: Activity }

export default function ActivitySection({ brand, paymentsRepo, onOpenOrder }) {
  const [group, setGroup] = useState('all')
  const [state, setState] = useState({ status: 'loading', events: [], next: null, error: '' })
  const [more, setMore] = useState(false)

  async function load(cursor = null) {
    if (cursor) setMore(true)
    else setState((s) => ({ ...s, status: 'loading', error: '' }))
    try {
      const res = await paymentsRepo.activity(brand.id, { limit: 50, cursor })
      if (!res.available) { setState({ status: 'unavailable', events: [], next: null, error: '' }); return }
      const events = res.data?.events || []
      setState((s) => ({ status: 'ready', events: cursor ? [...s.events, ...events] : events, next: res.data?.next || null, error: '' }))
    } catch (e) {
      console.error('[commerce] activity load failed:', e)
      setState((s) => ({ ...s, status: cursor ? s.status : 'error', error: e.message || 'Could not load activity.' }))
    } finally { setMore(false) }
  }
  useEffect(() => { load() }, [brand.id])

  const items = state.events.map((e, i) => ({ e, x: activityEntry(e), i }))
    .filter(({ x }) => group === 'all' || x.group === group)
    .map(({ e, x, i }) => {
      const Icon = ICONS[x.group] || Activity
      return {
        id: e.key || `${e.kind}-${e.at}-${i}`, icon: <Icon size={14} aria-hidden />, tone: x.tone, title: x.title,
        meta: [new Date(e.at).toLocaleString(), x.meta].filter(Boolean).join(' · '),
        onClick: e.order_id ? () => onOpenOrder(e.order_id) : undefined,
      }
    })

  return (
    <SectionCard title='Activity' sub='Orders, payments, refunds, returns, publishing, website and payout events, newest first.'
      actions={<Sel id='activity-group' aria-label='Show activity' value={group === 'all' ? '' : group} onChange={(v) => setGroup(v || 'all')} placeholder='Everything' options={ACTIVITY_GROUPS.slice(1).map(([value, label]) => ({ value, label }))} />}>
      {state.status === 'loading' ? <Loading text='Loading activity…' />
        : state.status === 'error' ? <ErrorState message={state.error} onRetry={() => load()} />
          : state.status === 'unavailable' ? <p role='status' style={{ margin: 0, fontSize: 13, color: theme.gray600 }}>The activity timeline is not switched on yet; it needs a database update ({MIGRATION}). Each order's own timeline is in Orders.</p>
            : (
              <>
                <ActivityList label='Commerce activity' items={items} emptyMessage={group === 'all' ? 'Nothing has happened in your online store yet.' : 'Nothing of this kind yet.'} />
                {state.next && <div style={{ marginTop: 10 }}><GhostBtn type='button' onClick={() => load(state.next)} disabled={more}>{more ? 'Loading…' : 'Show older activity'}</GhostBtn></div>}
              </>
            )}
    </SectionCard>
  )
}
