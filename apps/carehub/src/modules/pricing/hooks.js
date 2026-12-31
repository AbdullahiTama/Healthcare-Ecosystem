import { useMemo } from 'react'
import { useQuery, keepPreviousData } from '@tanstack/react-query'
import { pricingRepository } from './repository'

export const markupDefaultsKey = (businessId) => ['markup-defaults', businessId]
export const NO_DEFAULTS = Object.freeze({ available: false, retail: null, wholesale: null, canEdit: false })
const NO_ORIGINS = Object.freeze({})

// The business's default markups. Until they have loaded, or on a database without them, no default is set.
export function useMarkupDefaults(businessId) {
  const query = useQuery({ queryKey: markupDefaultsKey(businessId), enabled: !!businessId, queryFn: () => pricingRepository.getDefaults(businessId) })
  if (query.isError) console.warn('[pricing] default markups could not be loaded:', query.error?.message)
  return query.data || NO_DEFAULTS
}

// How the current prices of these products were set: { id: { retail, wholesale } }, 'manual' | 'auto' | 'bulk' | null.
export function usePriceOrigins(businessId, productIds, enabled = true) {
  const ids = useMemo(() => [...new Set(productIds.filter(Boolean))].sort(), [productIds])
  const query = useQuery({
    queryKey: ['price-origins', businessId, ids.join(',')],
    enabled: enabled && !!businessId && ids.length > 0,
    placeholderData: keepPreviousData,
    queryFn: () => pricingRepository.getOrigins(businessId, ids),
  })
  return query.data || NO_ORIGINS
}
