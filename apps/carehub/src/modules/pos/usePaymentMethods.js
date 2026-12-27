import { useCallback, useEffect, useMemo, useState } from 'react'
import { paymentMethodRepository } from './repositories/paymentMethods'
import { BUILTIN_METHODS, methodsFromRows, tillMethods } from './paymentMethods'

const CHANGED = 'carehub:payment-methods'
// Tells every open screen that the methods were saved (the saved copy on this device is already the new one).
export const announcePaymentMethods = (businessId) => globalThis.dispatchEvent?.(new CustomEvent(CHANGED, { detail: businessId }))

// The business's payment methods, for the till, for editing a sale and for Settings: { methods, main, more, tenders, status,
// error, reload }. status: 'loading' | 'ready' | 'not-set-up' (database update missing) | 'error'. It never blocks a sale:
// until the methods load, and when they cannot, the copy kept on this device is used, else the five built-in methods.
export function usePaymentMethods(businessId, repository = paymentMethodRepository) {
  const [state, setState] = useState({ businessId: null, rows: null, status: 'loading', error: null })
  const load = useCallback(async () => {
    if (!businessId) return
    try {
      const { ready, rows } = await repository.list(businessId)
      setState({ businessId, rows, status: ready ? 'ready' : 'not-set-up', error: null })
    } catch (error) {
      console.warn('[pos] payment methods not loaded, using the copy on this device', error?.message)
      setState((s) => ({ ...s, businessId, rows: s.businessId === businessId ? s.rows : null, status: 'error', error }))
    }
  }, [businessId, repository])
  useEffect(() => {
    load()
    const onChanged = (e) => { if (e.detail === businessId) load() }
    globalThis.addEventListener?.(CHANGED, onChanged)
    return () => globalThis.removeEventListener?.(CHANGED, onChanged)
  }, [load, businessId])
  const current = state.businessId === businessId
  const rows = current && state.rows ? state.rows : null
  const methods = useMemo(() => methodsFromRows(rows || (businessId ? repository.saved(businessId) : null)), [rows, businessId, repository])
  const till = useMemo(() => tillMethods(methods), [methods])
  return { methods, ...till, status: current ? state.status : 'loading', error: current ? state.error : null, reload: load }
}

// The business's own active methods a customer can repay credit by: names, or [] when it has none, while they load, and until
// the database takes them (carehub_20270442). Pass a businessId only while a repayment is being entered: null asks nothing.
export function useRepaymentMethods(businessId, repository = paymentMethodRepository) {
  const { tenders } = usePaymentMethods(businessId, repository)
  const own = useMemo(() => tenders.filter((m) => !BUILTIN_METHODS.includes(m)), [tenders])
  const [ready, setReady] = useState(false)
  const ask = !!businessId && own.length > 0 && !ready
  useEffect(() => {
    if (!ask) return undefined
    let live = true
    repository.takesRepayments()
      .then((yes) => { if (live) setReady(yes) })
      .catch((e) => console.warn('[pos] own methods not offered for repayments: could not check the database', e?.message))
    return () => { live = false }
  }, [ask, repository])
  return useMemo(() => (businessId && ready ? own : []), [businessId, ready, own])
}

// The business's own methods a refund can go back by: names, or [] while they load, when they cannot, and until the database
// takes them. Pass a businessId only while a refund is being entered: each refund asks again, so a method switched off since
// is not offered.
const NONE = []
export function useRefundMethods(businessId, repository = paymentMethodRepository) {
  const [state, setState] = useState({ businessId: null, own: NONE })
  useEffect(() => {
    setState({ businessId: null, own: NONE })
    if (!businessId) return undefined
    let live = true
    repository.refundMethods(businessId)
      .then((own) => { if (live) setState({ businessId, own }) })
      .catch((e) => console.warn('[pos] own methods not offered for the refund: could not load them', e?.message))
    return () => { live = false }
  }, [businessId, repository])
  return state.businessId === businessId ? state.own : NONE
}
