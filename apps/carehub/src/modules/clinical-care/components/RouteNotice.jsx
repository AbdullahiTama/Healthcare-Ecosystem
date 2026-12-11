import { useLocation } from 'react-router-dom'
import { theme } from '../../../styles/theme'

// A one-line confirmation carried across a navigation in the router's state ({ notice }). The dashboard remounts on
// every navigation (App.jsx keys <Routes> on location.key), so a toast raised just before navigating would be lost.
export default function RouteNotice() {
  const notice = useLocation().state?.notice
  if (!notice) return null
  return (
    <div role='status' style={{ padding: '10px 14px', borderRadius: theme.radius.md, background: theme.successBg, color: theme.success, fontSize: 13, fontWeight: 600, marginBottom: 12 }}>
      {notice}
    </div>
  )
}
