import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Loading, ErrorState, useToast, Toast } from '../../components/ui'
import { hospitalRepository as liveHospital } from '../hospital/repositories'
import { hospitalAccessFrom } from '../hospital/services'
import { useLoad, Tabs } from '../hospital/nursing/shared'
import { diagnosticsRepository } from './repository'
import { KINDS } from './service'
import NewRequest from './NewRequest'
import ServicesPanel from './ServicesPanel'
import BillingPanel from './BillingPanel'
import EquipmentPanel from './EquipmentPanel'
import QualityControlPanel from './QualityControlPanel'
import ConsumablesPanel from './ConsumablesPanel'

// The laboratory's or imaging's sections around its queue. `children` is the clinical queue; until the database has this
// feature (carehub_20270436), or when the price list cannot be read, only the queue (or `fallback`) is shown, as before.
export default function DiagnosticsWorkspace({ kind, businessId, products, perms, fallback = null, children, repository = diagnosticsRepository, hospitalRepository = liveHospital }) {
  const toast = useToast()
  const show = (m, o) => toast.show(m, o)
  const navigate = useNavigate()
  const [tab, setTab] = useState('queue')
  const [canConfigure, setCanConfigure] = useState(false)
  const [details, setDetails] = useState(false) // the fields of carehub_20270438
  const load = useLoad(() => repository.services(businessId, kind), `${businessId}/${kind}`, { label: 'Diagnostics', enabled: !!businessId })
  useEffect(() => {
    let live = true
    hospitalRepository.myAccess(businessId).then((a) => { if (live) setCanConfigure(!!hospitalAccessFrom(a)?.canConfigure) })
      .catch((e) => console.warn('[Diagnostics] access could not be read; settings stay hidden', e?.message || e))
    repository.hasDetails(businessId).then((yes) => { if (live) setDetails(yes) })
      .catch((e) => console.warn('[Diagnostics] could not tell which fields the database keeps; the newer ones stay hidden', e?.message || e))
    return () => { live = false }
  }, [businessId, hospitalRepository, repository])

  if (load.status === 'loading') return <Loading />
  // A failed read is not "no feature": the earlier bench would record elsewhere, so it is never the answer to one.
  if (load.status === 'error' && fallback) return <ErrorState message={load.error} onRetry={load.reload} />
  if (!load.data) return fallback || children
  const services = load.data
  const sells = Array.isArray(perms?.nav) ? perms.nav.includes('pos') : false
  const onBill = sells ? (customer) => navigate('/dashboard/pos', { state: { customer } }) : null
  const common = { kind, businessId, services, canConfigure, details, repository, hospitalRepository, toast: show }
  const tabs = [{ key: 'queue', label: kind === 'lab' ? 'Queue and results' : 'Worklist and reports' }, { key: 'new', label: 'New request' }, { key: 'billing', label: 'Billing' },
    { key: 'services', label: KINDS[kind].title }, ...(kind === 'lab' ? [{ key: 'qc', label: 'Quality control' }] : []), { key: 'equipment', label: 'Equipment' }, { key: 'consumables', label: 'Consumables' }]
  return (
    <div>
      <Tabs tabs={tabs} value={tab} onChange={setTab} label={kind === 'lab' ? 'Laboratory sections' : 'Imaging sections'} idPrefix={`dx-${kind}`} />
      <div role='tabpanel' id={`dx-${kind}-panel`} aria-labelledby={`dx-${kind}-tab-${tab}`}>
        {tab === 'queue' && children}
        {tab === 'new' && <NewRequest {...common} onBill={onBill} />}
        {tab === 'billing' && <BillingPanel {...common} onBill={onBill} />}
        {tab === 'services' && <ServicesPanel {...common} onChanged={load.reload} />}
        {tab === 'qc' && <QualityControlPanel {...common} />}
        {tab === 'equipment' && <EquipmentPanel {...common} />}
        {tab === 'consumables' && <ConsumablesPanel {...common} products={products} />}
      </div>
      <Toast msg={toast.msg} type={toast.type} />
    </div>
  )
}
