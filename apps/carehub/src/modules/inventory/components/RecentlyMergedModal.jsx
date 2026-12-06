import { useEffect, useState } from 'react'
import { GitMerge, Undo2 } from 'lucide-react'
import { Modal, GhostBtn, Loading, Empty, ErrorState } from '../../../components/ui'
import { theme } from '../../../styles/theme'
import { businessDateTime } from '../../../lib/businessDay'
import { describeRestore } from '../mergeReview'

const { navy, gray500, gray600, border, success, danger } = theme

// Duplicate merges of this business, one line per merge, with Undo (CODE_AUDIT A93). Undo puts the merged products
// back under their original ids, with their barcodes, records and as much of their stock as the kept product still
// holds (restore_merged_products). `loadMerges()` and `onRestore(mergeId)` come from the product repository; the
// sentences come from mergeReview.js.
export default function RecentlyMergedModal({ loadMerges, onRestore, onClose }) {
  const [state, setState] = useState({ status: 'loading', rows: [] })
  const [busyId, setBusyId] = useState(null)
  const [message, setMessage] = useState({ text: '', ok: true })

  async function load() {
    setState((s) => ({ ...s, status: 'loading' }))
    try { setState({ status: 'ready', rows: await loadMerges() }) } catch (e) {
      console.error('[inventory] recently merged failed:', e?.message)
      // Before carehub_20270302 is installed the table does not exist.
      setState({ status: /merged_products|PGRST205|42P01/.test(String(e?.message)) ? 'unavailable' : 'error', rows: [] })
    }
  }
  // Loaded once when the list opens: loadMerges is a new function on every render of the page.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { load() }, [])

  async function undo(m) {
    setBusyId(m.merge_id); setMessage({ text: '', ok: true })
    try {
      setMessage({ text: describeRestore(await onRestore(m.merge_id)), ok: true })
      await load()
    } catch (e) {
      console.error('[inventory] undo merge failed:', e?.message)
      setMessage({ text: e?.code ? e.message : 'Could not undo the merge. Check your connection and try again.', ok: false })
    } finally { setBusyId(null) }
  }

  return (
    <Modal show onClose={onClose} title='Recently merged products' footer={<GhostBtn onClick={onClose} style={{ flex: 1, padding: 12 }}>Close</GhostBtn>}>
      {message.text && <div role={message.ok ? 'status' : 'alert'} style={{ fontSize: 13, color: message.ok ? success : danger, fontWeight: 700, marginBottom: 10, lineHeight: 1.5 }}>{message.text}</div>}
      {state.status === 'loading' ? <Loading text='Loading merges…' /> : state.status === 'unavailable' ? (
        <Empty icon={<GitMerge size={36} />} message='Merge history will be available once the latest CareHub update is installed.' />
      ) : state.status === 'error' ? (
        <ErrorState message="We couldn't load your merges." onRetry={load} />
      ) : state.rows.length === 0 ? (
        <Empty icon={<GitMerge size={36} />} message='No products have been merged here.' />
      ) : (
        <ul aria-label='Merges' style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 8 }}>
          {state.rows.map((m) => {
            const left = m.count - m.restored
            return (
              <li key={m.merge_id} style={{ display: 'flex', justifyContent: 'space-between', gap: 10, alignItems: 'center', flexWrap: 'wrap', padding: 12, borderRadius: theme.radius.md, border: `1px solid ${border}` }}>
                <div style={{ minWidth: 0, flex: '1 1 220px' }}>
                  <div style={{ fontWeight: 800, fontSize: 13, color: navy }}>{m.count} merged into {m.keeper_name}</div>
                  <div style={{ fontSize: 12, color: gray600 }}>{businessDateTime(m.merged_at)}{m.by ? ' · ' + m.by : ''}</div>
                  <ul style={{ listStyle: 'none', margin: '4px 0 0', padding: 0 }}>
                    {m.products.map((p, i) => (
                      <li key={i} style={{ fontSize: 11.5, color: p.restored ? success : gray500 }}>
                        {p.name}{p.barcode ? ` · barcode ${p.barcode}` : ''}{p.units_moved ? ` · ${p.units_moved} units moved` : ''}{p.restored ? ' · restored' : ''}
                      </li>
                    ))}
                  </ul>
                </div>
                {left > 0 && (
                  <GhostBtn onClick={() => undo(m)} disabled={!!busyId} aria-label={`Undo merge into ${m.keeper_name}`} style={{ display: 'flex', alignItems: 'center', gap: 6, whiteSpace: 'nowrap' }}>
                    <Undo2 size={13} aria-hidden='true' /> {busyId === m.merge_id ? 'Undoing…' : 'Undo merge'}
                  </GhostBtn>
                )}
              </li>
            )
          })}
        </ul>
      )}
    </Modal>
  )
}
