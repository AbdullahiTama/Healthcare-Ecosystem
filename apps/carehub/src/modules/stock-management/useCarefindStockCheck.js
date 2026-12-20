import { useCallback, useEffect, useRef, useState } from 'react'
import { carefindStockCheckRepository } from './carefindStockCheck'

// The business's CareFind listings that need a stock check (carefindStockCheck.js).
//   status: 'loading' | 'ready' | 'error'
//   listings: [{ id, stock, stock_checked_at }] when ready
//   reload(): read again (after a count is saved, or "Try again")
// A failure is logged and shown as an error state; it never blocks the screen it sits on.
export function useCarefindStockCheck(businessId, repository = carefindStockCheckRepository) {
  const [state, setState] = useState({ status: 'loading', listings: [] })
  const run = useRef(0)

  const reload = useCallback(async () => {
    const mine = ++run.current
    if (!businessId) { setState({ status: 'ready', listings: [] }); return }
    setState((s) => ({ ...s, status: 'loading' }))
    try {
      const listings = await repository.getListingsToCheck(businessId)
      if (mine === run.current) setState({ status: 'ready', listings })
    } catch (error) {
      console.warn('[carefind stock check] could not read listings to check:', error?.message || error)
      if (mine === run.current) setState({ status: 'error', listings: [] })
    }
  }, [businessId, repository])

  useEffect(() => {
    reload()
    return () => { run.current += 1 }
  }, [reload])

  return { ...state, reload }
}
