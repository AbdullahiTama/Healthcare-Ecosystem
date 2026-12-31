import { useNavigate } from 'react-router-dom'
import { ArrowLeft } from 'lucide-react'
import { theme } from '../../styles/theme'
import { ErrorState, Loading } from '../../components/ui'
import { useBreakpoint } from '../../hooks/useBreakpoint'
import { useAuthUserId } from './useSalesReportData'
import ShiftControl from './ShiftControl'

const { bg, border, gray500, gray600, navy } = theme

// Opening and closing a shift without Sales & Accounts (route /dashboard/pos/shift), for a role with Blind Sales: the
// report page that normally holds the shift button is closed to it.
export default function ShiftPage({ brand, perms, showToast }) {
  const navigate = useNavigate()
  const { isMobile } = useBreakpoint()
  const userId = useAuthUserId()
  const gutter = isMobile ? 16 : 24
  return (
    <div style={{ background: bg, minHeight: '100%' }}>
      <div style={{ background: 'white', borderBottom: `1px solid ${border}`, padding: `12px ${gutter}px`, display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
        <button onClick={() => navigate('/dashboard/pos')} aria-label='Back to the POS'
          style={{ display: 'flex', alignItems: 'center', gap: 6, padding: 8, borderRadius: theme.radius.md, border: `1px solid ${border}`, background: 'white', color: navy, fontWeight: 700, fontSize: 12, cursor: 'pointer', whiteSpace: 'nowrap' }}>
          <ArrowLeft size={16} />
        </button>
        <div style={{ flex: 1, minWidth: 160 }}>
          <h1 style={{ margin: 0, fontSize: 18, fontWeight: 900, color: navy }}>Your shift</h1>
          <div style={{ fontSize: 12, color: gray500 }}>{brand?.name}</div>
        </div>
      </div>
      <div style={{ padding: `16px ${gutter}px`, display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 12 }}>
        <p style={{ margin: 0, fontSize: 13, color: gray600, lineHeight: 1.5, maxWidth: 520 }}>
          Open a shift when you start selling. When you finish, count the cash in the drawer and close it.
        </p>
        {userId === undefined ? <Loading text='Loading your shift…' />
          : !userId ? <ErrorState message='We could not confirm who is signed in. Sign out and in again.' />
          : <ShiftControl brand={brand} userId={userId} showToast={showToast} blind={!!perms?.blindSales} />}
      </div>
    </div>
  )
}
