import { matchTier, distanceBetween, rankProducts, rankSellers } from './nearbyRanking'

// Lagos reference points: the user in Yaba; sellers in Yaba (~0.5 km), Ikeja (~10 km) and Lekki (~20 km).
const USER = { lat: 6.5095, lng: 3.3711 }
const YABA = { lat: 6.5140, lng: 3.3720 }
const IKEJA = { lat: 6.6018, lng: 3.3515 }
const LEKKI = { lat: 6.4474, lng: 3.5440 }

const p = (id, over = {}) => ({ id, name: 'Paracetamol 500mg', generic_name: 'Paracetamol', category: 'Medicines', stock: 10, coords: null, created_at: '2026-11-01', ...over })
const pick = (r) => ({ name: r.name, genericName: r.generic_name, category: r.category, stock: r.stock, coords: r.coords, createdAt: r.created_at })
const ids = (rows) => rows.map((r) => r.id)

describe('matchTier', () => {
  it('ranks a name or generic name starting with the search first, then containing it, then category only', () => {
    expect(matchTier('para', { name: 'Paracetamol' })).toBe(0)
    expect(matchTier('para', { name: 'Emzor', genericName: 'Paracetamol' })).toBe(0)
    expect(matchTier('cetamol', { name: 'Paracetamol' })).toBe(1)
    expect(matchTier('medicine', { name: 'Paracetamol', category: 'Medicines' })).toBe(2)
    expect(matchTier('zzz', { name: 'Paracetamol' })).toBe(3)
  })
  it('treats an empty search as matching everything equally', () => {
    expect(matchTier('  ', { name: 'Anything' })).toBe(0)
  })
  it('ignores case and surrounding spaces', () => {
    expect(matchTier('  PARA ', { name: 'paracetamol' })).toBe(0)
  })
})

describe('distanceBetween', () => {
  it('measures metres between two points', () => {
    const d = distanceBetween(USER, IKEJA)
    expect(d).toBeGreaterThan(9000)
    expect(d).toBeLessThan(12000)
  })
  it('is null without a usable location on either side', () => {
    expect(distanceBetween(null, YABA)).toBeNull()
    expect(distanceBetween(USER, null)).toBeNull()
    expect(distanceBetween(USER, { lat: 'x', lng: 3 })).toBeNull()
    expect(distanceBetween(USER, { lat: 120, lng: 3 })).toBeNull()
  })
})

describe('rankProducts', () => {
  it('puts the nearest pharmacy first among equally relevant, available products', () => {
    const rows = [p('lekki', { coords: LEKKI }), p('ikeja', { coords: IKEJA }), p('yaba', { coords: YABA })]
    expect(ids(rankProducts(rows, { query: 'paracetamol', userCoords: USER, pick }))).toEqual(['yaba', 'ikeja', 'lekki'])
  })

  it('keeps availability above distance: an in-stock pharmacy further away beats an out-of-stock one next door', () => {
    const rows = [p('yaba-out', { coords: YABA, stock: 0 }), p('lekki-in', { coords: LEKKI })]
    expect(ids(rankProducts(rows, { query: 'paracetamol', userCoords: USER, pick }))).toEqual(['lekki-in', 'yaba-out'])
  })

  it('keeps relevance above distance: a category-only match nearby comes after a name match further away', () => {
    const rows = [p('near-cat', { name: 'Vitamin C', generic_name: 'Ascorbic acid', category: 'Paracetamol & pain', coords: YABA }), p('far-name', { coords: LEKKI })]
    expect(ids(rankProducts(rows, { query: 'paracetamol', userCoords: USER, pick }))).toEqual(['far-name', 'near-cat'])
  })

  it('ranks distance before the finer starts-with / contains difference', () => {
    const rows = [p('far-starts', { coords: LEKKI }), p('near-contains', { name: 'Emzor Paracetamol', generic_name: '', coords: YABA })]
    expect(ids(rankProducts(rows, { query: 'paracetamol', userCoords: USER, pick }))).toEqual(['near-contains', 'far-starts'])
  })

  it('puts sellers with no known location after every located one', () => {
    const rows = [p('unknown'), p('lekki', { coords: LEKKI })]
    expect(ids(rankProducts(rows, { query: 'paracetamol', userCoords: USER, pick }))).toEqual(['lekki', 'unknown'])
  })

  it('without the user\'s location: relevance, availability, then newest', () => {
    const rows = [
      p('old', { created_at: '2026-01-01', coords: YABA }),
      p('new', { created_at: '2026-11-20', coords: LEKKI }),
      p('out', { created_at: '2026-11-24', stock: 0 }),
    ]
    expect(ids(rankProducts(rows, { query: 'paracetamol', userCoords: null, pick }))).toEqual(['new', 'old', 'out'])
  })

  it('treats unknown stock as available', () => {
    const rows = [p('zero', { stock: 0, coords: YABA }), p('unknown', { stock: null, coords: LEKKI })]
    expect(ids(rankProducts(rows, { query: '', userCoords: USER, pick }))).toEqual(['unknown', 'zero'])
  })

  it('adds distance_m to located rows and leaves the input untouched', () => {
    const rows = [p('yaba', { coords: YABA }), p('none')]
    const out = rankProducts(rows, { query: '', userCoords: USER, pick })
    expect(out[0].distance_m).toBeGreaterThan(0)
    expect(out[1].distance_m).toBeUndefined()
    expect(rows[0].distance_m).toBeUndefined()
  })

  it('is stable for ties', () => {
    const rows = [p('a'), p('b'), p('c')]
    expect(ids(rankProducts(rows, { query: '', userCoords: null, pick }))).toEqual(['a', 'b', 'c'])
  })
})

describe('rankSellers (a medicine\'s "Where to buy")', () => {
  const s = (id, over = {}) => ({ id, stock: 5, coords: null, price: 500, ...over })
  const pickS = (r) => ({ stock: r.stock, coords: r.coords, price: r.price })

  it('nearest in-stock seller first, then by price', () => {
    const rows = [s('lekki-cheap', { coords: LEKKI, price: 300 }), s('yaba', { coords: YABA, price: 700 }), s('ikeja', { coords: IKEJA })]
    expect(ids(rankSellers(rows, { userCoords: USER, pick: pickS }))).toEqual(['yaba', 'ikeja', 'lekki-cheap'])
  })
  it('out of stock last, even next door', () => {
    const rows = [s('yaba-out', { coords: YABA, stock: 0 }), s('lekki', { coords: LEKKI })]
    expect(ids(rankSellers(rows, { userCoords: USER, pick: pickS }))).toEqual(['lekki', 'yaba-out'])
  })
  it('without a location: in stock, then cheapest; a hidden price last', () => {
    const rows = [s('dear', { price: 900 }), s('hidden', { price: null }), s('cheap', { price: 200 }), s('out', { stock: 0, price: 100 })]
    expect(ids(rankSellers(rows, { userCoords: null, pick: pickS }))).toEqual(['cheap', 'dear', 'hidden', 'out'])
  })
})

describe('rankSellers: recently confirmed stock first (A147)', () => {
  it('among sellers with stock, confirmed ones (and rows with no freshness, ranked as before) come first, even when farther; out of stock stays last', () => {
    const rows = [
      { id: 'near-unconfirmed', stock: 5, confirmed: false, km: 1 },
      { id: 'out', stock: 0, confirmed: false, km: 0.5 },
      { id: 'far-confirmed', stock: 5, confirmed: true, km: 8 },
      { id: 'legacy', stock: 5, km: 3 },
    ]
    const USER = { lat: 6.5, lng: 3.35 }
    const pick = (r) => ({ stock: r.stock, confirmed: r.confirmed, coords: { lat: 6.5 + r.km / 111, lng: 3.35 }, price: 100 })
    expect(rankSellers(rows, { userCoords: USER, pick }).map((r) => r.id)).toEqual(['legacy', 'far-confirmed', 'near-unconfirmed', 'out'])
  })
})

describe('rankProducts: recently confirmed stock first (A147 follow-up, carefind_20270325)', () => {
  const USER = { lat: 6.5, lng: 3.35 }
  const at = (km) => ({ lat: 6.5 + km / 111, lng: 3.35 })
  const pickC = (r) => ({ name: r.name, stock: r.stock, confirmed: r.confirmed, coords: at(r.km), createdAt: null })

  it('within the name-match group: confirmed in stock, then unconfirmed, then out of stock; distance only inside a tier', () => {
    const rows = [
      { id: 'near-unconfirmed', name: 'Amoxil', stock: 5, confirmed: false, km: 1 },
      { id: 'nearest-out', name: 'Amoxil', stock: 0, confirmed: false, km: 0.2 },
      { id: 'far-confirmed', name: 'Amoxil', stock: 5, confirmed: true, km: 9 },
      { id: 'personal-listing', name: 'Amoxil', stock: 3, km: 4 },
      { id: 'near-confirmed', name: 'Amoxil', stock: 5, confirmed: true, km: 2 },
    ]
    expect(rankProducts(rows, { query: 'amox', userCoords: USER, pick: pickC }).map((r) => r.id))
      .toEqual(['near-confirmed', 'personal-listing', 'far-confirmed', 'near-unconfirmed', 'nearest-out'])
  })

  it('a name match that is unconfirmed still comes before a confirmed category-only match', () => {
    const rows = [
      { id: 'category-confirmed', name: 'Augmentin', category: 'Amoxicillin combos', stock: 5, confirmed: true, km: 1 },
      { id: 'name-unconfirmed', name: 'Amoxil', stock: 5, confirmed: false, km: 5 },
    ]
    const pick = (r) => ({ ...pickC(r), category: r.category })
    expect(rankProducts(rows, { query: 'amox', userCoords: USER, pick }).map((r) => r.id)).toEqual(['name-unconfirmed', 'category-confirmed'])
  })

  it('without `confirmed`, ranks as before (in stock or unknown, then out of stock)', () => {
    const rows = [{ id: 'out', name: 'Amoxil', stock: 0, km: 1 }, { id: 'unknown', name: 'Amoxil', stock: null, km: 3 }]
    const pick = (r) => ({ name: r.name, stock: r.stock, coords: at(r.km) })
    expect(rankProducts(rows, { query: 'amox', userCoords: USER, pick }).map((r) => r.id)).toEqual(['unknown', 'out'])
  })
})
