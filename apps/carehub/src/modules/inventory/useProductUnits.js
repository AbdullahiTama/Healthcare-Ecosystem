import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { productUnitRepository } from './repositories/productUnits'

const NONE = []

// The packaging units of a business's products. Until they have loaded, or when the database has none, every product
// behaves as one without units: `unitsOf` returns an empty list.
// status: 'loading' | 'ready' | 'unavailable' (no migration) | 'error'.
export function useProductUnits(businessId, repository = productUnitRepository) {
  const [state, setState] = useState({ status: 'loading', units: NONE, names: NONE })
  const latest = useRef(0)

  const reload = useCallback(async () => {
    const run = ++latest.current
    if (!businessId) { setState({ status: 'unavailable', units: NONE, names: NONE }); return }
    try {
      const r = await repository.list(businessId)
      if (run === latest.current) setState({ status: r.available ? 'ready' : 'unavailable', units: r.units, names: r.names })
    } catch (e) {
      console.error('[units] product units could not be loaded:', e?.message)
      if (run === latest.current) setState((s) => ({ ...s, status: 'error' }))
    }
  }, [businessId, repository])

  useEffect(() => { setState({ status: 'loading', units: NONE, names: NONE }); reload(); return () => { latest.current++ } }, [reload])

  const byProduct = useMemo(() => {
    const m = new Map()
    for (const u of state.units) m.set(u.product_id, [...(m.get(u.product_id) || []), u])
    return m
  }, [state.units])
  const unitsOf = useCallback((productId) => byProduct.get(productId) || NONE, [byProduct])

  // After a save: this product's units are replaced without another request.
  const setUnitsOf = useCallback((productId, units) => setState((s) => ({
    ...s, units: [...s.units.filter((u) => u.product_id !== productId), ...units],
    names: [...new Set([...s.names, ...units.map((u) => u.label)])],
  })), [])

  return { status: state.status, names: state.names, unitsOf, setUnitsOf, reload }
}
