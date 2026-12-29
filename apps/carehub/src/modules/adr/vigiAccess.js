import { fetchWithSession } from '../../lib/sessionFetch'

// Whether the server can reach VigiAccess: { state: 'disabled' | 'not_configured' | 'contract_unavailable' }.
export async function getVigiAccessStatus() {
  const res = await fetchWithSession('/api/medicine-safety')
  if (!res.ok) throw new Error(`medicine-safety ${res.status}`)
  return res.json()
}
