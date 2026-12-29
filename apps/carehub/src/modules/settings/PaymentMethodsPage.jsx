import { useNavigate } from 'react-router-dom'
import { ArrowLeft } from 'lucide-react'
import { theme } from '../../styles/theme'
import { Toast, useToast } from '../../components/ui'
import { useBreakpoint } from '../../hooks/useBreakpoint'
import PosSettings from './PosSettings'

const { bg, border, gray500, navy } = theme

// The till's payment methods for staff whose role has "Manage payment methods" (route /dashboard/pos/payment-methods). The
// Settings page stays the Owner's; this opens only its payment methods card. The database checks the switch again on save.
export default function PaymentMethodsPage({ brand }) {
  const navigate = useNavigate()
  const { isMobile } = useBreakpoint()
  const { msg, type, show: showToast } = useToast()
  const gutter = isMobile ? 16 : 24
  return (
    <div style={{ background: bg, minHeight: '100%' }}>
      <div style={{ background: 'white', borderBottom: `1px solid ${border}`, padding: `12px ${gutter}px`, display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
        <button onClick={() => navigate('/dashboard/pos')} aria-label='Back to the POS'
          style={{ display: 'flex', alignItems: 'center', gap: 6, padding: 8, borderRadius: theme.radius.md, border: `1px solid ${border}`, background: 'white', color: navy, fontWeight: 700, fontSize: 12, cursor: 'pointer', whiteSpace: 'nowrap' }}>
          <ArrowLeft size={16} />
        </button>
        <div style={{ flex: 1, minWidth: 160 }}>
          <h1 style={{ margin: 0, fontSize: 18, fontWeight: 900, color: navy }}>Payment methods</h1>
          <div style={{ fontSize: 12, color: gray500 }}>{brand?.name}</div>
        </div>
      </div>
      <div style={{ padding: `16px ${gutter}px` }}>
        <PosSettings businessId={brand?.id} showToast={showToast} />
      </div>
      <Toast msg={msg} type={type} />
    </div>
  )
}
