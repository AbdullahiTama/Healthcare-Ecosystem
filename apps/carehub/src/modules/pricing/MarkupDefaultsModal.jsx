import { useEffect, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Modal, GhostBtn, TealBtn, Inp, Loading, ErrorState } from '../../components/ui'
import { theme } from '../../styles/theme'
import { fmt } from '../../lib/utils'
import { autoSellingPrice } from '../../lib/pricingMath'
import { refusalMessage } from '../../lib/dbErrors'
import { pricingRepository } from './repository'
import { markupDefaultsKey } from './hooks'
import { markupError } from './markup'

const { gray500, gray600, danger, bg } = theme

// The markups used to fill in selling prices from a cost. Changing them moves no existing price.
export default function MarkupDefaultsModal({ brand, showToast, onClose }) {
  const queryClient = useQueryClient()
  const query = useQuery({ queryKey: markupDefaultsKey(brand.id), queryFn: () => pricingRepository.getDefaults(brand.id) })
  const [form, setForm] = useState(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const data = query.data
  useEffect(() => { if (data && !form) setForm({ retail: data.retail == null ? '' : String(data.retail), wholesale: data.wholesale == null ? '' : String(data.wholesale) }) }, [data, form])

  const problems = form ? { retail: markupError(form.retail, true), wholesale: markupError(form.wholesale, true) } : {}
  const invalid = !!(problems.retail || problems.wholesale)
  const num = (v) => (String(v).trim() === '' ? null : Number(v))

  async function save() {
    if (saving || invalid) return
    setSaving(true); setError('')
    try {
      await pricingRepository.setDefaults(brand.id, { retail: num(form.retail), wholesale: num(form.wholesale) })
      await queryClient.invalidateQueries({ queryKey: markupDefaultsKey(brand.id) })
      showToast?.('Default markups saved.', { type: 'success' })
      onClose()
    } catch (e) {
      console.error('[pricing] default markups not saved:', e?.message)
      setError(refusalMessage(e, 'Could not save the default markups. Please try again.'))
      setSaving(false)
    }
  }

  const ready = form && data?.available
  return (
    <Modal show onClose={onClose} title='Default markups'
      footer={<>
        <GhostBtn onClick={onClose} style={{ flex: 1, padding: 12 }}>{ready ? 'Cancel' : 'Close'}</GhostBtn>
        {ready && <TealBtn onClick={save} disabled={saving || invalid} aria-busy={saving} style={{ flex: 1, padding: 12 }}>{saving ? 'Saving…' : 'Save'}</TealBtn>}
      </>}>
      {query.isLoading ? <Loading text='Loading…' /> : query.isError ? (
        <ErrorState message="We couldn't load the default markups." onRetry={() => query.refetch()} />
      ) : !data.available ? (
        <div role='status' style={{ fontSize: 13, color: gray600 }}>Default markups become available once the latest database update is applied. Until then new products are priced at cost + 50%.</div>
      ) : form && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div style={{ fontSize: 13, color: gray600, lineHeight: 1.5 }}>When you enter a cost on a purchase, CareHub fills in both selling prices from these. You can still change each price. Prices already in Inventory do not move.</div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 180px), 1fr))', gap: 12 }}>
            <Inp label='Retail markup (%)' type='number' inputMode='decimal' min='0' value={form.retail} onChange={(v) => setForm((f) => ({ ...f, retail: v }))} placeholder='50' error={problems.retail} helperText='Blank: 50% for new products only' />
            <Inp label='Wholesale markup (%)' type='number' inputMode='decimal' min='0' value={form.wholesale} onChange={(v) => setForm((f) => ({ ...f, wholesale: v }))} placeholder='Not set' error={problems.wholesale} helperText='Blank: wholesale is not filled in' />
          </div>
          {!invalid && (
            <div style={{ padding: 12, borderRadius: theme.radius.md, background: bg, fontSize: 12.5, color: gray600 }}>
              Example, cost {fmt(1000)}: retail {fmt(autoSellingPrice(1000, num(form.retail) ?? 50))}{num(form.wholesale) != null && <>, wholesale {fmt(autoSellingPrice(1000, num(form.wholesale)))}</>}.
              <span style={{ color: gray500 }}> Prices round up to the next naira.</span>
            </div>
          )}
          {error && <div role='alert' style={{ fontSize: 13, color: danger }}>{error}</div>}
        </div>
      )}
    </Modal>
  )
}
