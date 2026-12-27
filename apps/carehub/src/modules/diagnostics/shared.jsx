import { useState } from 'react'
import { refusalMessage } from '../../lib/dbErrors'
import { muted } from '../hospital/nursing/shared'

/** Runs a write: busy while it runs, a toast with the database's own sentence when it refuses. Resolves to the result, or undefined. */
export function useAction(toast, label = 'Diagnostics') {
  const [busy, setBusy] = useState(false)
  async function run(fn, done) {
    setBusy(true)
    try {
      const r = await fn()
      if (done) toast(typeof done === 'function' ? done(r) : done)
      return r === undefined ? null : r
    } catch (e) {
      console.error(`[${label}] could not save`, e)
      toast(refusalMessage(e, 'Could not save. Nothing was changed; please try again.'), { type: 'error' })
      return undefined
    } finally { setBusy(false) }
  }
  return { busy, run }
}

export const listStyle = { listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: 10 }
export const rowStyle = { padding: '12px 16px', display: 'flex', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap', alignItems: 'center' }
export const when = (t) => (t ? new Date(t).toLocaleString('en-NG', { dateStyle: 'medium', timeStyle: 'short' }) : '')
export const Note = ({ children }) => <div style={{ ...muted, margin: '4px 0 12px', maxWidth: 720 }}>{children}</div>
