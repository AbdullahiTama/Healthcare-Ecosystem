import { useCallback, useEffect, useMemo, useState } from 'react'
import { categoryRepository, findCategory, mergeCategories } from '../productCategories'

// The categories to offer for a business (standard + created + used by its products), and `create` to add one.
// Loading the saved list never blocks the field: until it arrives (or if it fails) the standard list and the
// products' categories are offered, and the failure is logged.
export function useProductCategories(businessId, products = [], repository = categoryRepository) {
  const [saved, setSaved] = useState([])
  const [status, setStatus] = useState(businessId ? 'loading' : 'ready')

  useEffect(() => {
    let live = true
    if (!businessId) { setSaved([]); setStatus('ready'); return undefined }
    setStatus('loading')
    repository.list(businessId)
      .then((names) => { if (live) { setSaved(names); setStatus('ready') } })
      .catch((e) => {
        console.warn('[categories] could not load the business\'s categories:', e?.message || e)
        if (live) setStatus('error')
      })
    return () => { live = false }
  }, [businessId, repository])

  const fromProducts = useMemo(
    () => Array.from(new Set((products || []).map((p) => p?.cat || p?.category).filter(Boolean))),
    [products],
  )
  const categories = useMemo(() => mergeCategories(saved, fromProducts), [saved, fromProducts])

  // Resolves { name, saved, existing }: an existing category (any spelling) is reused, not created again.
  const create = useCallback(async (name) => {
    const existing = findCategory(categories, name)
    if (existing) return { name: existing, saved: true, existing: true }
    const result = await repository.create(businessId, name)
    setSaved((prev) => (findCategory(prev, result.name) ? prev : [...prev, result.name]))
    console.info('[categories] category created', { saved: result.saved })
    return { ...result, existing: false }
  }, [businessId, categories, repository])

  return { categories, create, status }
}
