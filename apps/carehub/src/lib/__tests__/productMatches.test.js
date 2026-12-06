// Product duplicate detection (owner review 2026-12-01, item 4): brand name, generic name and strength together.
import { describe, it, expect } from 'vitest'
import { normalize, parseStrength, stripStrength, productIdentity, isSameProduct, findDuplicate, findAllDuplicateGroups, createDuplicateIndex, findByProductName } from '../productMatches.js'

describe('normalize', () => {
  it('lowercases, trims and collapses whitespace', () => {
    expect(normalize('  AmoxiL   Capsule ')).toBe('amoxil capsule')
  })

  it('strips punctuation that would otherwise split a name', () => {
    expect(normalize('Paracetamol-125mg/5ml')).toBe('paracetamol125mg5ml')
    expect(normalize('Dolo (650mg)')).toBe('dolo 650mg')
  })

  it('treats undefined, null and empty as empty', () => {
    expect(normalize(undefined)).toBe('')
    expect(normalize(null)).toBe('')
    expect(normalize('')).toBe('')
  })
})

describe('parseStrength', () => {
  it('reads a strength however it is written', () => {
    expect(parseStrength('Panadol 500mg')).toBe('500mg')
    expect(parseStrength('Panadol 500 mg tablets')).toBe('500mg')
    expect(parseStrength('PANADOL 500MG')).toBe('500mg')
    expect(parseStrength('Dolo (650mg)')).toBe('650mg')
  })

  it('compares mass in mg: 0.5 g = 500 mg = 500000 mcg; 1 g = 1000 mg', () => {
    expect(parseStrength('Augmentin 1g')).toBe('1000mg')
    expect(parseStrength('X 0.5 g')).toBe('500mg')
    expect(parseStrength('X 0,5g')).toBe('500mg')
    expect(parseStrength('Vitamin B12 500mcg')).toBe('0.5mg')
    expect(parseStrength('Vitamin B12 500 µg')).toBe('0.5mg')
  })

  it('keeps per-volume strengths, combinations, percentages and units', () => {
    expect(parseStrength('Paracetamol syrup 120mg/5ml')).toBe('120mg/5ml')
    expect(parseStrength('Amoxicillin 125 mg / 5 ml')).toBe('125mg/5ml')
    expect(parseStrength('Co-amoxiclav 500mg/125mg')).toBe('500mg/125mg')
    expect(parseStrength('Artemether 20mg + Lumefantrine 120mg')).toBe('20mg+120mg')
    expect(parseStrength('Hydrocortisone cream 1%')).toBe('1%')
    expect(parseStrength('Vitamin D3 1000 IU')).toBe('1000iu')
    expect(parseStrength('Vitamin D3 10,000 IU')).toBe('10000iu')
    expect(parseStrength('Insulin 100 units/ml')).toBe('100iu/1ml')
  })

  it('finds no strength where there is none (a letter-number name is not a strength)', () => {
    expect(parseStrength('Panadol Extra')).toBe('')
    expect(parseStrength('Vitamin B12')).toBe('')
    expect(parseStrength('Vitamin D3')).toBe('')
    expect(parseStrength('Lozenges 24')).toBe('')
    expect(parseStrength('')).toBe('')
  })
})

describe('productIdentity', () => {
  it('splits brand, generic and strength', () => {
    expect(productIdentity({ name: 'Panadol Extra 500mg Tablets', generic_name: 'Paracetamol' }))
      .toEqual({ brand: 'panadol extra tablets', generic: 'paracetamol', strength: '500mg' })
  })

  it('reads the strength from the generic name when the brand name has none', () => {
    expect(productIdentity({ name: 'Emzor Paracetamol', generic_name: 'Paracetamol 500mg' }).strength).toBe('500mg')
  })

  it('uses an explicit strength when the row carries one (library and master catalogue rows)', () => {
    expect(productIdentity({ name: 'Amoxil', generic_name: 'Amoxicillin', strength: '0.5 g' }).strength).toBe('500mg')
  })

  it('accepts genericName as well as generic_name', () => {
    expect(productIdentity({ name: 'Amoxil 500mg', genericName: 'Amoxicillin' }).generic).toBe('amoxicillin')
  })

  it('stripStrength leaves the rest of the name', () => {
    expect(normalize(stripStrength('Panadol 500 mg caplets'))).toBe('panadol caplets')
  })

  it('a strength per tablet is removed whole ("/tablet" left no "let" behind)', () => {
    expect(productIdentity({ name: 'Zinc 20 mg/tablet' })).toEqual({ brand: 'zinc', generic: '', strength: '20mg/1tab' })
    expect(isSameProduct({ name: 'Zinc 20 mg/tablet' }, { name: 'Zinc 20mg/tab' })).toBe(true)
  })
})

// The owner's rule, on the cases from the review.
describe('isSameProduct: brand, generic and strength together', () => {
  const panadol500 = { name: 'Panadol 500mg', generic_name: 'Paracetamol' }

  it('the same brand, generic and strength is a potential duplicate, however it is typed', () => {
    expect(isSameProduct(panadol500, { name: 'PANADOL 500 mg', generic_name: 'paracetamol' })).toBe(true)
    expect(isSameProduct({ name: 'Augmentin 1g', generic_name: 'Co-amoxiclav' }, { name: 'Augmentin 1000mg', generic_name: 'Co-amoxiclav' })).toBe(true)
  })

  it('different brands are not duplicates, even with the same generic and strength', () => {
    expect(isSameProduct(panadol500, { name: 'Emzor Paracetamol 500mg', generic_name: 'Paracetamol' })).toBe(false)
    expect(isSameProduct(panadol500, { name: 'Tylenol 500mg', generic_name: 'Paracetamol' })).toBe(false)
  })

  it('different strengths are not duplicates', () => {
    expect(isSameProduct(panadol500, { name: 'Panadol 1000mg', generic_name: 'Paracetamol' })).toBe(false)
    expect(isSameProduct({ name: 'Amoxil 250mg', generic_name: 'Amoxicillin' }, { name: 'Amoxil 500mg', generic_name: 'Amoxicillin' })).toBe(false)
    expect(isSameProduct({ name: 'Amoxil syrup 125mg/5ml', generic_name: 'Amoxicillin' }, { name: 'Amoxil syrup 250mg/5ml', generic_name: 'Amoxicillin' })).toBe(false)
  })

  it('different generic names are not duplicates', () => {
    expect(isSameProduct({ name: 'Zinc 20mg', generic_name: 'Zinc sulphate' }, { name: 'Zinc 20mg', generic_name: 'Zinc gluconate' })).toBe(false)
  })

  it('a strength stated on one and not the other is not a duplicate', () => {
    expect(isSameProduct({ name: 'Panadol', generic_name: 'Paracetamol' }, panadol500)).toBe(false)
  })

  it('a blank generic name is unknown, not different: it does not decide', () => {
    expect(isSameProduct({ name: 'Panadol 500mg' }, panadol500)).toBe(true)
    expect(isSameProduct({ name: 'Panadol 500mg' }, { name: 'Panadol 500mg' })).toBe(true)
  })

  it('a product with no name is never a duplicate', () => {
    expect(isSameProduct({ name: '' }, { name: '' })).toBe(false)
  })
})

describe('findDuplicate', () => {
  const products = [
    { id: '1', name: 'Amoxil 500mg', generic_name: 'Amoxicillin' },
    { id: '2', name: 'Panadol 500mg', generic_name: 'Paracetamol' },
  ]

  it('finds the product with the same brand, generic and strength', () => {
    expect(findDuplicate(products, 'panadol 500 MG', 'Paracetamol', null)).toEqual(products[1])
  })

  it('a different brand of the same generic is not a duplicate (it used to be)', () => {
    expect(findDuplicate(products, 'Tylenol 500mg', 'paracetamol', null)).toBeNull()
  })

  it('the same brand at another strength is not a duplicate', () => {
    expect(findDuplicate(products, 'Amoxil 250mg', 'Amoxicillin', null)).toBeNull()
  })

  it('a name typed without its generic still finds the stocked product', () => {
    expect(findDuplicate(products, 'Amoxil 500mg', '', null)).toEqual(products[0])
  })

  it('returns null when both names are empty', () => {
    expect(findDuplicate(products, '', '', null)).toBeNull()
  })

  it('never matches the product being edited against itself', () => {
    expect(findDuplicate(products, 'Amoxil 500mg', 'Amoxicillin', '1')).toBeNull()
  })
})

describe('findAllDuplicateGroups', () => {
  it('groups only products that match on all three', () => {
    const all = [
      { id: '1', name: 'Amoxil 500mg', generic_name: 'Amoxicillin' },
      { id: '2', name: 'Panadol 500mg', generic_name: 'Paracetamol' },
      { id: '3', name: 'amoxil 500 mg', generic_name: 'Amoxicillin' },
      { id: '4', name: 'Tylenol 500mg', generic_name: 'Paracetamol' },       // other brand
      { id: '5', name: 'Panadol 1000mg', generic_name: 'Paracetamol' },      // other strength
      { id: '6', name: 'Emzor Paracetamol 500mg', generic_name: 'Paracetamol' },
    ]
    expect(findAllDuplicateGroups(all).map((g) => g.map((p) => p.id))).toEqual([['1', '3']])
  })

  it('a pharmacy stocking many brands of one generic has no duplicates (the reported problem)', () => {
    const brands = ['Panadol', 'Emzor Paracetamol', 'Tylenol', 'Paracetamol M&B', 'Calpol']
    const list = brands.flatMap((b, i) => [
      { id: i + 'a', name: b + ' 500mg', generic_name: 'Paracetamol' },
      { id: i + 'b', name: b + ' 1000mg', generic_name: 'Paracetamol' },
    ])
    expect(findAllDuplicateGroups(list)).toEqual([])
  })

  it('never chains: sharing a generic with one product and a name with another is not one group', () => {
    const list = [
      { id: '1', name: 'A', generic_name: 'X' },
      { id: '2', name: 'B', generic_name: 'X' },
      { id: '3', name: 'B', generic_name: 'Y' },
    ]
    expect(findAllDuplicateGroups(list)).toEqual([])
  })

  it('a product without a generic name joins the one group of its brand and strength', () => {
    const list = [
      { id: '1', name: 'Panadol 500mg', generic_name: 'Paracetamol' },
      { id: '2', name: 'Panadol 500mg', generic_name: '' },
    ]
    expect(findAllDuplicateGroups(list).map((g) => g.map((p) => p.id))).toEqual([['1', '2']])
  })

  it('but not when that brand and strength has two generic names (which group would be a guess)', () => {
    const list = [
      { id: '1', name: 'Zinc 20mg', generic_name: 'Zinc sulphate' },
      { id: '2', name: 'Zinc 20mg', generic_name: 'Zinc sulphate' },
      { id: '3', name: 'Zinc 20mg', generic_name: 'Zinc gluconate' },
      { id: '4', name: 'Zinc 20mg', generic_name: '' },
    ]
    expect(findAllDuplicateGroups(list).map((g) => g.map((p) => p.id))).toEqual([['1', '2']])
  })

  it('keeps each group in catalogue order (Clean up keeps the first)', () => {
    const list = [
      { id: '9', name: 'Panadol 500mg', generic_name: '' },
      { id: '1', name: 'Panadol 500mg', generic_name: 'Paracetamol' },
    ]
    expect(findAllDuplicateGroups(list)[0].map((p) => p.id)).toEqual(['9', '1'])
  })

  it('returns no groups for an empty list', () => {
    expect(findAllDuplicateGroups([])).toEqual([])
  })
})

describe('createDuplicateIndex', () => {
  const list = [
    { id: '1', name: 'Amoxil 500mg', generic_name: 'Amoxicillin' },
    { id: '2', name: 'Panadol 500mg', generic_name: 'Paracetamol' },
    { id: '3', name: 'Emzor Paracetamol 500mg', generic_name: 'Paracetamol' },
    { id: '4', name: 'Amoxil 500mg', genericName: 'Amoxicillin trihydrate' },
    { id: '5', name: '', generic_name: '' },
    { id: '6', name: 'Amoxil 500mg', generic_name: '' },
  ]
  const queries = [
    ['amoxil 500MG', ''],
    ['Amoxil 500mg', 'Amoxicillin'],
    ['Amoxil 500mg', 'Amoxicillin trihydrate'],
    ['Amoxil 500mg', 'Something else'],
    ['Amoxil 250mg', 'Amoxicillin'],
    ['Unknown', 'paracetamol'],
    ['Panadol 500 mg!', 'Ibuprofen'],
    ['No match', 'Nothing'],
    ['', ''],
    [null, undefined],
  ]

  it('gives exactly the same answer as findDuplicate', () => {
    const index = createDuplicateIndex(list)
    for (const [name, generic] of queries) {
      expect(index.find(name, generic)).toBe(findDuplicate(list, name, generic))
    }
  })

  it('add() makes later rows findable (the import\'s own earlier rows)', () => {
    const index = createDuplicateIndex([])
    index.add({ name: 'Zinc 20mg', generic_name: 'Zinc', row: 2 })
    expect(index.find('zinc 20 mg', 'Zinc').row).toBe(2)
    expect(index.find('zinc 20 mg', 'Zinc gluconate')).toBeNull()
  })

  it('handles an empty catalog', () => {
    expect(createDuplicateIndex([]).find('Panadol', 'Paracetamol')).toBeNull()
  })
})

// Purchases asks "which product is this line?" from its name alone; unchanged by the duplicate rule.
describe('findByProductName', () => {
  const list = [{ id: '1', name: 'Panadol 500mg', generic_name: 'Paracetamol' }, { id: '2', name: 'Amoxil' }]
  it('matches the normalised name exactly', () => {
    expect(findByProductName(list, ' panadol 500MG ')).toBe(list[0])
    expect(findByProductName(list, 'Panadol 1000mg')).toBeNull()
    expect(findByProductName(list, '')).toBeNull()
    expect(findByProductName(list, 'Amoxil', '2')).toBeNull()
  })
})
