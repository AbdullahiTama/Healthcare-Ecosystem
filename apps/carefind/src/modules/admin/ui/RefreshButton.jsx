// The page-header Refresh control every admin section uses. One component so the label, icon, busy state and size are
// the same on every screen.
import { RefreshCw } from 'lucide-react'
import { Button } from '../../../components/ui'

export default function RefreshButton({ busy = false, onClick, label = 'Refresh' }) {
  return (
    <Button variant="ghost" leftIcon={<RefreshCw size={14} aria-hidden="true" />} disabled={busy} aria-busy={busy || undefined} onClick={onClick}>
      {busy ? 'Refreshing…' : label}
    </Button>
  )
}
