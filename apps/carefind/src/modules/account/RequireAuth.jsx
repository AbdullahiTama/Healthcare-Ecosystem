import { Navigate, useLocation } from 'react-router-dom'
import { useAuth } from '../../providers/AuthContext'
import { Loading } from '../../components/ui'

export default function RequireAuth({ children }) {
  const { user, loading } = useAuth()
  const location = useLocation()
  if (loading) return <Loading text="Checking your session..." />
  if (!user) return <Navigate to="/login" replace state={{ from: location.pathname + location.search }} />
  return children
}
