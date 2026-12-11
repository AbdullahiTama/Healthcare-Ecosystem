// A Web Storage stand-in (getItem/setItem/removeItem/key/length) for modules that take their storage by injection.
// `failWrites: true` makes setItem throw, as a full quota or private mode does.
export function memoryStorage({ failWrites = false } = {}) {
  const map = new Map()
  const storage = {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => {
      if (failWrites) throw new Error('QuotaExceededError')
      map.set(k, String(v))
    },
    removeItem: (k) => map.delete(k),
    key: (i) => [...map.keys()][i] ?? null,
  }
  Object.defineProperty(storage, 'length', { get: () => map.size })
  return storage
}
