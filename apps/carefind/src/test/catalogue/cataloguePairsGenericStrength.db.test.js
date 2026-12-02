// @vitest-environment node
// carehub_20270228_catalogue_pairs_generic_strength on PGlite (owner review 2026-12-01, item 4, for the Master Catalog):
// a name or similar-name pair is not suggested when the generic names or the recorded strengths differ; a blank one
// does not decide; a shared barcode is always suggested. Same live shapes as catalogueHealth.db.test.js.
import { describe, it, expect, beforeAll, vi } from 'vitest'
import { createCatalogueDb, sessions, repoFile, A } from './catalogueDb.js'

vi.setConfig({ testTimeout: 60000, hookTimeout: 120000 })
const MIGRATION = repoFile('supabase/migrations/carehub_20270228_catalogue_pairs_generic_strength.sql')
const id = (n) => `d0000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const M = {
  zincS: id(1), zincG: id(2),            // same name, generic names differ
  amox250: id(3), amox500: id(4),        // same name, recorded strengths differ
  panA: id(5), panB: id(6),              // same name, one has no generic name
  barA: id(7), barB: id(8),              // same barcode, generic names differ
  ibuA: id(9), ibuB: id(10),             // near-identical names, same generic name
}
let db, as
const pairOf = (x, y) => [x, y].sort().join('|')
const pairs = async () => (await as('owner@allen.com', (q) => q('select * from catalogue_pairs($1)', [A]))).map((p) => [[p.item_a, p.item_b].sort().join('|'), p.reason])

beforeAll(async () => {
  db = await createCatalogueDb()
  ;({ as } = sessions(db))
  await db.exec(`
    insert into master_products (id, business_id, name, generic_name, strength, barcode, default_price, category_code, rx_status, category) values
      ('${M.zincS}', '${A}', 'Zinc 20mg', 'Zinc sulphate', null, null, 100, 'vitamins', 'otc', 'Vitamins'),
      ('${M.zincG}', '${A}', 'Zinc-20mg', 'Zinc gluconate', null, null, 100, 'vitamins', 'otc', 'Vitamins'),
      ('${M.amox250}', '${A}', 'Amoxil caps', 'Amoxicillin', '250 mg', null, 500, 'antibiotics', 'prescription_only', 'Antibiotics'),
      ('${M.amox500}', '${A}', 'Amoxil-caps', 'Amoxicillin', '500mg', null, 900, 'antibiotics', 'prescription_only', 'Antibiotics'),
      ('${M.panA}', '${A}', 'Panadol Extra', null, null, null, 400, 'analgesics', 'otc', 'Analgesics'),
      ('${M.panB}', '${A}', 'Panadol-Extra', 'Paracetamol', null, null, 400, 'analgesics', 'otc', 'Analgesics'),
      ('${M.barA}', '${A}', 'Cough syrup', 'Dextromethorphan', null, '4444', 300, 'medicines_other', 'otc', 'Medicines'),
      ('${M.barB}', '${A}', 'Chesty cough', 'Guaifenesin', null, '4444', 300, 'medicines_other', 'otc', 'Medicines'),
      ('${M.ibuA}', '${A}', 'Ibuprofen 400mg tablets', 'Ibuprofen', '400 mg', null, 200, 'analgesics', 'otc', 'Analgesics'),
      ('${M.ibuB}', '${A}', 'Ibuprofen 400mg tablet', 'ibuprofen', '400mg', null, 200, 'analgesics', 'otc', 'Analgesics');
  `)
})

describe('Master Catalog duplicate pairs: generic name and strength', () => {
  it('before the migration, items whose generic names or strengths differ were suggested', async () => {
    const keys = (await pairs()).map(([k]) => k)
    expect(keys).toContain(pairOf(M.zincS, M.zincG))
    expect(keys).toContain(pairOf(M.amox250, M.amox500))
  })

  it('after it: different generic names or strengths are never suggested; a blank one does not decide; a barcode always pairs', async () => {
    await db.exec(MIGRATION)
    const got = Object.fromEntries(await pairs())
    expect(got[pairOf(M.zincS, M.zincG)]).toBeUndefined()
    expect(got[pairOf(M.amox250, M.amox500)]).toBeUndefined()
    expect(got[pairOf(M.panA, M.panB)]).toBe('name')
    expect(got[pairOf(M.barA, M.barB)]).toBe('barcode')
    expect(got[pairOf(M.ibuA, M.ibuB)]).toBe('similar')   // "400 mg" = "400mg", "Ibuprofen" = "ibuprofen"
  })

  it('still refuses another business', async () => {
    expect(await as('owner@bello.com', (q) => q('select * from catalogue_pairs($1)', [A]))).toEqual([])
  })

  it('can be applied again', async () => {
    await db.exec(MIGRATION)
    expect(Object.fromEntries(await pairs())[pairOf(M.panA, M.panB)]).toBe('name')
  })
})
