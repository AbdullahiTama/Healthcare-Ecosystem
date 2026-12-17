// Cart Provider - React context for cart state management
// Provides cart state and actions to all components

import { createContext, useContext, useState, useEffect, useCallback, useMemo } from 'react'
import { cartRepository } from './cartRepository'

const CartContext = createContext(null)

// repository: the CareFind Shop cart by default; a business website passes its own (createCartRepository(websiteCartKey(slug))).
export function CartProvider({ children, repository = cartRepository }) {
  const [items, setItems] = useState([])
  const [count, setCount] = useState(0)
  const [total, setTotal] = useState(0)

  // Sync with localStorage on mount
  useEffect(() => {
    const loadedItems = repository.getAll()
    setItems(loadedItems)
    setCount(repository.getCount())
    setTotal(repository.getTotal())
  }, [repository])

  // Actions are stable (they only touch the repository singleton and state setters) so memoized consumers,
  // such as the product cards, are not re-rendered by an unrelated cart change.
  const refresh = useCallback((updated) => {
    setItems(updated)
    setCount(repository.getCount())
    setTotal(repository.getTotal())
  }, [repository])

  const addItem = useCallback((item) => refresh(repository.add(item)), [refresh, repository])
  const removeItem = useCallback((ecommerce_product_id) => refresh(repository.remove(ecommerce_product_id)), [refresh, repository])
  const updateQuantity = useCallback((ecommerce_product_id, quantity) => refresh(repository.updateQuantity(ecommerce_product_id, quantity)), [refresh, repository])
  const clearCart = useCallback(() => {
    setItems(repository.clear())
    setCount(0)
    setTotal(0)
  }, [repository])

  const value = useMemo(() => ({
    items,
    count,
    total,
    addItem,
    removeItem,
    updateQuantity,
    clearCart,
    isEmpty: items.length === 0
  }), [items, count, total, addItem, removeItem, updateQuantity, clearCart])

  return (
    <CartContext.Provider value={value}>
      {children}
    </CartContext.Provider>
  )
}

// Hook to use cart context
export function useCart() {
  const context = useContext(CartContext)
  if (!context) {
    throw new Error('useCart must be used within CartProvider')
  }
  return context
}
