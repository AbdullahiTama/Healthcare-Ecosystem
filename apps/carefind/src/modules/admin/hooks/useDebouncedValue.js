// The value, once it has stopped changing for `delay` ms. Server-searched lists use it so a query is sent when the
// admin pauses typing, not on every key.
import { useEffect, useState } from 'react'

export function useDebouncedValue(value, delay = 300) {
  const [settled, setSettled] = useState(value)
  useEffect(() => {
    const t = setTimeout(() => setSettled(value), delay)
    return () => clearTimeout(t)
  }, [value, delay])
  return settled
}
