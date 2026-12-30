import { useRef, useState } from 'react'
import { refusalMessage } from '../../lib/dbErrors'
import { intentKey } from '../../lib/intentKey'

// Runs one write at a time. The same data sent again (a retry after a lost answer) keeps its request key, so the server applies it
// once; changed data is a new request.
export function useAction() {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const last = useRef({ body: '', key: '' })
  async function run(name, data, send) {
    if (busy) return null
    const body = name + JSON.stringify(data ?? null)
    if (last.current.body !== body) last.current = { body, key: intentKey('external-' + name) }
    setBusy(true); setError('')
    try {
      const r = await send(last.current.key)
      last.current = { body: '', key: '' }
      return r ?? true
    } catch (e) {
      console.error('[external transfers] ' + name + ' failed:', e?.message)
      setError(refusalMessage(e, 'Could not complete this. Check your connection and try again; it will not be recorded twice.'))
      return null
    } finally { setBusy(false) }
  }
  return { busy, error, setError, run }
}
