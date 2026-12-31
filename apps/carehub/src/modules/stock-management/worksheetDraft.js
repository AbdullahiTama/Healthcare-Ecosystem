// The stock count being typed, as kept on this device (usePersistentDraft): one small record per line, in screen order.
// Only what the person entered is kept. The product itself (its cost included) is read from the catalogue again, so no
// cost price is written to browser storage unless the person typed a new one.
export function worksheetToDraft(worksheet, isCostChanged = () => false) {
  return worksheet.map((w) => ({
    id: w.product.id, seq: w.seq, adjustmentQty: w.adjustmentQty, direction: w.direction, reason: w.reason, expiryDate: w.expiryDate, price: w.price,
    ...(w.unit ? { unit: w.unit } : {}),
    ...(isCostChanged(w) ? { costPrice: w.costPrice } : {}),
  }))
}

// `makeLine(product)` builds a fresh line with today's stock and prices; the entered values go on top. A product that is
export function worksheetFromDraft(lines, products, makeLine) {
  const byId = new Map(products.map((p) => [p.id, p]))
  return (Array.isArray(lines) ? lines : []).flatMap((l) => {
    const product = byId.get(l?.id)
    if (!product) return []
    const line = makeLine(product)
    return [{
      ...line, seq: l.seq || 0, adjustmentQty: l.adjustmentQty ?? 0, direction: l.direction === '-' ? '-' : '+', reason: l.reason || '',
      expiryDate: l.expiryDate ?? line.expiryDate, price: l.price ?? line.price,
      ...(l.unit ? { unit: l.unit } : {}),
      ...(line.costPrice !== undefined && l.costPrice !== undefined ? { costPrice: l.costPrice } : {}),
    }]
  })
}
