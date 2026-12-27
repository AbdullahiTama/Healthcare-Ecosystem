import { useEffect, useMemo, useState } from 'react'
import { Plus, X } from 'lucide-react'
import { Modal, Inp, GhostBtn, TealBtn, ConfirmDialog } from '../../../components/ui'
import { theme } from '../../../styles/theme'
import { refusalMessage } from '../../../lib/dbErrors'
import { STANDARD_UNITS, blankUnitRow, rowsFromUnits, checkUnitRows, unitRowsPayload, quantityText, unitPlural } from '../../../lib/productUnits'
import { productUnitRepository } from '../repositories/productUnits'

const { navy, gray600, gray500, gray100, border, danger, tealDeep, tealMist, warning, warningBg, bg } = theme

const USES = [['purchase', 'Buying'], ['wholesale', 'Wholesale'], ['retail', 'Retail'], ['dispensing', 'Dispensing']]

// The packaging of one product: its smallest unit (what stock is counted in) and the larger ones, each with what it
// holds, where it is used and its own price (docs/carehub/PRODUCT_UNITS_AND_CONVERSIONS.md). Nothing is filled in for
// the person: how many tablets are in a card is on the product's own label. Saving makes new versions; what was
// already bought, sold or counted keeps the packaging it was recorded with.
export default function ProductUnitsModal({ product, units, names = [], canEditPrice, showToast, onSaved, onClose, repository = productUnitRepository }) {
  const [rows, setRows] = useState(() => (units.length ? rowsFromUnits(units) : [blankUnitRow({ base: true, retail: true, dispensing: true })]))
  const [showErrors, setShowErrors] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [confirm, setConfirm] = useState(null)   // 'base' | 'remove'
  const check = useMemo(() => checkUnitRows(rows), [rows])
  // Quantities such as 2.5 are offered once the database takes them.
  const [partsReady, setPartsReady] = useState(false)
  useEffect(() => {
    let live = true
    repository.takesParts?.()
      .then((yes) => { if (live) setPartsReady(yes) })
      .catch((e) => console.warn('[units] part quantities not offered: could not check the database', e?.message))
    return () => { live = false }
  }, [repository])
  const base = rows.find((r) => r.base)
  const suggestions = useMemo(() => [...new Set([...STANDARD_UNITS, ...names])], [names])

  const set = (key, patch) => setRows((rs) => {
    const before = rs.find((r) => r.key === key)
    const was = before.label.trim().toLowerCase()
    return rs.map((r) => {
      if (r.key === key) return { ...r, ...patch }
      // A renamed unit stays inside the units that contain it.
      return patch.label !== undefined && was && r.of.trim().toLowerCase() === was ? { ...r, of: patch.label } : r
    })
  })
  const add = () => setRows((rs) => [...rs, blankUnitRow({ of: rs[rs.length - 1]?.label || '' })])
  const remove = (key) => setRows((rs) => rs.filter((r) => r.key !== key))

  async function save(list, confirmBase = false) {
    if (saving) return
    setConfirm(null)
    setError('')
    setSaving(true)
    try {
      const saved = await repository.save(product.id, unitRowsPayload(list), { confirmBase, expected: units.map((u) => u.id) })
      console.info('[units] packaging saved', { product: product.id, units: saved.length })
      showToast(saved.length ? 'Packaging of ' + product.name + ' saved.' : product.name + ' no longer has packaging units.', { type: 'success' })
      onSaved(saved)
    } catch (e) {
      setSaving(false)
      if (/CONFIRM_BASE/.test(String(e?.message))) { setConfirm('base'); return }
      console.error('[units] save failed:', e?.message)
      setError(refusalMessage(e, 'The packaging could not be saved. Nothing was changed; please try again.'))
    }
  }
  const submit = () => {
    if (!check.ok) { setShowErrors(true); setError('Some units need attention: see the highlighted fields.'); return }
    save(rows)
  }

  return (
    <>
      <Modal show onClose={onClose} title={'Units and packaging: ' + product.name} wide preventBackdropClose
        footer={<>
          <GhostBtn onClick={onClose} style={{ flex: 1, padding: '12px' }}>Cancel</GhostBtn>
          <TealBtn onClick={submit} disabled={saving} aria-busy={saving} style={{ flex: 1, padding: '12px', opacity: saving ? 0.7 : 1 }}>{saving ? 'Saving...' : 'Save packaging'}</TealBtn>
        </>}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <p style={{ margin: 0, fontSize: 12.5, color: gray600, lineHeight: 1.6 }}>
            Stock is always counted in the smallest unit. Add a larger unit only when you know exactly what it holds. Each unit is sold at the price you enter for it, never one worked out from another.
          </p>
          <datalist id='unit-names'>{suggestions.map((n) => <option key={n} value={n} />)}</datalist>
          {rows.map((r, i) => {
            const p = (showErrors && check.problems[r.key]) || {}
            const name = r.label.trim() || 'this unit'
            const factor = check.factors[r.key]
            const inner = rows.filter((x) => x.key !== r.key && x.label.trim())
            return (
              <fieldset key={r.key} style={{ margin: 0, padding: 12, borderRadius: theme.radius.md, border: `1px solid ${Object.keys(p).length ? danger : gray100}`, background: bg, minWidth: 0 }}>
                <legend style={{ fontSize: 12, fontWeight: 800, color: navy, padding: '0 4px' }}>{r.base ? 'Smallest unit' : r.label.trim() || 'Larger unit ' + i}</legend>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))', gap: 10, alignItems: 'start' }}>
                  <Inp id={r.key + '-label'} label='Name' list='unit-names' value={r.label} onChange={(v) => set(r.key, { label: v })} maxLength={40} required
                    placeholder={r.base ? 'e.g. Tablet' : 'e.g. Card'} error={p.label} helperText={r.base ? `Your stock of ${Number(product.stock) || 0} is counted in this` : undefined} />
                  {!r.base && (
                    <>
                      <Inp id={r.key + '-count'} label={`How many in one ${name}`} type='number' inputMode='numeric' min='1' step='1' value={r.count} onChange={(v) => set(r.key, { count: v })} required error={p.count} />
                      <div>
                        <label htmlFor={r.key + '-of'} style={{ display: 'block', fontSize: 11, fontWeight: 700, color: gray600, marginBottom: 6 }}>Of which unit</label>
                        <select id={r.key + '-of'} value={inner.find((x) => x.label.trim().toLowerCase() === r.of.trim().toLowerCase())?.label || ''} onChange={(e) => set(r.key, { of: e.target.value })}
                          aria-invalid={!!p.of} aria-describedby={p.of ? r.key + '-of-error' : undefined}
                          style={{ width: '100%', minHeight: 44, padding: '9px 12px', borderRadius: theme.radius.md, border: `1px solid ${p.of ? danger : border}`, fontSize: 13, background: 'white', color: navy, fontFamily: theme.fontFamily }}>
                          <option value=''>Choose…</option>
                          {inner.map((x) => <option key={x.key} value={x.label}>{x.label}</option>)}
                        </select>
                        {p.of && <div id={r.key + '-of-error'} style={{ fontSize: 11, color: danger, marginTop: 4 }}>{p.of}</div>}
                      </div>
                    </>
                  )}
                </div>
                <div role='group' aria-label={`Where ${name} is used`} style={{ display: 'flex', gap: 14, flexWrap: 'wrap', marginTop: 10 }}>
                  {USES.map(([k, label]) => (
                    <label key={k} style={{ display: 'inline-flex', alignItems: 'center', gap: 6, minHeight: 32, fontSize: 12.5, color: navy, cursor: 'pointer' }}>
                      <input type='checkbox' checked={r[k]} onChange={(e) => set(r.key, { [k]: e.target.checked })} /> {label}
                    </label>
                  ))}
                </div>
                {!r.base && (partsReady || r.part) && (
                  <label style={{ display: 'flex', alignItems: 'flex-start', gap: 6, marginTop: 6, fontSize: 12.5, color: navy, cursor: 'pointer' }}>
                    <input type='checkbox' checked={r.part} onChange={(e) => set(r.key, { part: e.target.checked })} aria-describedby={r.key + '-part'} style={{ marginTop: 2 }} />
                    <span>Allow part of one, such as 2.5
                      <span id={r.key + '-part'} style={{ display: 'block', fontSize: 11.5, color: gray500 }}>
                        For weight, length and liquid, or half packs. The quantity must still come to a whole number of {base?.label.trim() ? unitPlural(base.label.trim(), 2) : 'the smallest unit'}.
                      </span>
                    </span>
                  </label>
                )}
                {!r.base && (r.retail || r.dispensing || r.wholesale) && (
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 10, marginTop: 8 }}>
                    {(r.retail || r.dispensing) && <Inp id={r.key + '-retail'} label={`Retail price of one ${name} (₦)`} type='number' min='0' value={r.retail_price} onChange={(v) => set(r.key, { retail_price: v })} readOnly={!canEditPrice} required error={p.retail_price} />}
                    {r.wholesale && <Inp id={r.key + '-wholesale'} label={`Wholesale price of one ${name} (₦)`} type='number' min='0' value={r.wholesale_price} onChange={(v) => set(r.key, { wholesale_price: v })} readOnly={!canEditPrice} required error={p.wholesale_price} />}
                  </div>
                )}
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginTop: 8, flexWrap: 'wrap', fontSize: 12, color: gray500 }}>
                  <span>
                    {r.base ? 'Sold at the product’s own retail and wholesale prices.' : factor > 0 && base?.label.trim() ? <>One {name} = <strong style={{ color: navy }}>{quantityText(factor, base.label.trim())}</strong></> : ''}
                  </span>
                  {!r.base && (
                    <button type='button' onClick={() => remove(r.key)} aria-label={'Remove ' + name}
                      style={{ display: 'inline-flex', alignItems: 'center', gap: 4, minHeight: 32, padding: '4px 10px', borderRadius: theme.radius.sm, border: `1px solid ${border}`, background: 'white', color: danger, fontWeight: 700, fontSize: 12, cursor: 'pointer' }}>
                      <X size={13} aria-hidden='true' /> Remove
                    </button>
                  )}
                </div>
              </fieldset>
            )
          })}
          <button type='button' onClick={add} disabled={rows.length >= 20}
            style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6, minHeight: 44, borderRadius: theme.radius.md, border: `1px dashed ${tealDeep}`, background: tealMist, color: tealDeep, fontWeight: 700, fontSize: 13, cursor: 'pointer' }}>
            <Plus size={15} aria-hidden='true' /> Add a larger unit
          </button>
          {units.length > 0 && (
            <div style={{ fontSize: 12, color: gray600, lineHeight: 1.6 }}>
              A change applies from now on. Past purchases, sales and counts keep the packaging they were recorded with.{' '}
              <button type='button' onClick={() => setConfirm('remove')} disabled={saving} style={{ border: 'none', background: 'none', padding: 0, color: danger, fontWeight: 700, fontSize: 12, cursor: 'pointer', textDecoration: 'underline' }}>Stop using units for this product</button>
            </div>
          )}
          {!canEditPrice && <div style={{ padding: '8px 12px', borderRadius: theme.radius.md, background: warningBg, fontSize: 12, color: warning }}>Your role cannot set selling prices, so a new unit can be used for buying and stock, but not for selling until its price is added.</div>}
          {error && <div role='alert' style={{ fontSize: 13, color: danger }}>{error}</div>}
        </div>
      </Modal>
      <ConfirmDialog show={confirm === 'base'} onClose={() => setConfirm(null)} onConfirm={() => save(rows, true)}
        title={`Is the stock counted in ${base?.label.trim()}?`} danger={false} confirmLabel='Yes, that is right'
        consequence={`${product.name} shows ${Number(product.stock) || 0} in stock. From now on that means ${quantityText(product.stock, base?.label.trim() || '')}. If it was counted in something else, go back and correct the stock with a stock count first.`} />
      <ConfirmDialog show={confirm === 'remove'} onClose={() => setConfirm(null)} onConfirm={() => save([])}
        title='Stop using units for this product?' confirmLabel='Stop using units'
        consequence={`${product.name} goes back to a plain quantity. Its stock figure does not change, and past records keep their units.`} />
    </>
  )
}
