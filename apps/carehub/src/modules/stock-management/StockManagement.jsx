import { useSearchParams } from 'react-router-dom'
import Inventory from '../inventory/Inventory'
import StockValidation from './StockValidation'
import StockHistory from './StockHistory'
import SalesVelocity from './SalesVelocity'
import ExpiryBreakdown from './ExpiryBreakdown'
import ExternalTransfers from '../external-transfers/ExternalTransfers'
import { canSeeExternalTransfers } from '../../lib/permissions'
import { theme } from '../../styles/theme'
import { Tabs, TabPanel } from '../../components/ui'

const TABS = [
  { id: 'inventory', label: 'Inventory' },
  { id: 'validation', label: 'Stock Validation' },
  { id: 'history', label: 'Stock History' },
  { id: 'velocity', label: 'Sales velocity' },
  { id: 'expiry', label: 'Expiry' },
  { id: 'external', label: 'External transfers' },
]

export default function StockManagement(props) {
  const [searchParams, setSearchParams] = useSearchParams()
  // Read from the URL on every render, so a notification opened while this page is already showing switches the
  // tab and its list. An older expiry notification linked to ?expiry=… without a tab: it opens the Expiry tab.
  const requested = searchParams.get('tab')
  // Sales velocity is worked out from the sales themselves, which a role with Blind Sales cannot read.
  const tabs = TABS.filter(t => (t.id === 'velocity' ? !props.perms?.blindSales : t.id === 'external' ? canSeeExternalTransfers(props.role, props.perms) : true))
  const activeTab = tabs.some(t => t.id === requested) ? requested : (!requested && searchParams.get('expiry') ? 'expiry' : 'inventory')
  const expirySection = ['expiring', 'expired'].includes(searchParams.get('expiry')) ? searchParams.get('expiry') : ''
  const velocityGroup = ['fast', 'steady', 'slow', 'none'].includes(searchParams.get('group')) ? searchParams.get('group') : ''

  const handleTabChange = (tabId) => {
    setSearchParams({ tab: tabId })
  }
  const setParam = (key, value) => {
    const next = { tab: activeTab }
    if (value) next[key] = value
    setSearchParams(next)
  }

  return (
    <>
      <Tabs label='Stock Management' idPrefix='stock' tabs={tabs} value={activeTab} onChange={handleTabChange} marginBottom={theme.layout.sectionGap} />
      <TabPanel id={activeTab} idPrefix='stock'>
        {activeTab === 'inventory' && <Inventory {...props} />}
        {activeTab === 'validation' && <StockValidation {...props} />}
        {activeTab === 'history' && <StockHistory brand={props.brand} />}
        {activeTab === 'velocity' && <SalesVelocity {...props} group={velocityGroup} onGroupChange={g => setParam('group', g)} />}
        {activeTab === 'expiry' && <ExpiryBreakdown {...props} section={expirySection} onSectionChange={s => setParam('expiry', s)} />}
        {activeTab === 'external' && <ExternalTransfers {...props} />}
      </TabPanel>
    </>
  )
}
