import { useId, useRef, useState, useEffect } from 'react'
import { Plus } from 'lucide-react'
import { theme } from '../../../styles/theme'
import { categoryNameError, cleanCategoryName, findCategory, MAX_CATEGORY_LENGTH } from '../productCategories'

const CREATE = '__create_category__'

// A product category picker with "Create new category" (pharmacy feedback 2026-12, item 2). Choosing it opens a
// name field; the new category is saved to the business's list (onCreate) and selected. A name that already exists
// (any capitalisation) selects the existing one instead of creating a duplicate.
//
// compact: the small inline form used on a Purchases line.
export default function CategoryField({ id, label = 'Category', value, onChange, categories = [], onCreate, compact = false, ariaLabel }) {
  const autoId = useId()
  const selectId = id || autoId + '-cat'
  const nameId = selectId + '-new'
  const errorId = selectId + '-error'
  const [creating, setCreating] = useState(false)
  const [name, setName] = useState('')
  const [error, setError] = useState('')
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const nameRef = useRef(null)

  useEffect(() => { if (creating) nameRef.current?.focus() }, [creating])

  // The product's own category stays selectable even if it is in no list (an old or uploaded spelling).
  const options = value && !findCategory(categories, value) ? [...categories, value] : categories

  function pick(e) {
    const v = e.target.value
    if (v === CREATE) { setCreating(true); setError(''); setNote(''); return }
    setNote('')
    onChange(v)
  }

  function cancel() {
    setCreating(false); setName(''); setError('')
  }

  async function save() {
    if (busy) return
    const problem = categoryNameError(name)
    if (problem) { setError(problem); return }
    const existing = findCategory(categories, name)
    if (existing) {
      onChange(existing)
      setNote(`"${existing}" already exists, so it was selected.`)
      cancel()
      return
    }
    setBusy(true)
    try {
      const result = onCreate ? await onCreate(cleanCategoryName(name)) : { name: cleanCategoryName(name), saved: false }
      onChange(result.name)
      setNote(result.saved
        ? `"${result.name}" was added to your categories.`
        : `"${result.name}" will be saved with this product.`)
      cancel()
    } catch (e) {
      console.error('[categories] could not create category:', e)
      setError('The category could not be saved. Check your connection and try again.')
    } finally {
      setBusy(false)
    }
  }

  const font = compact ? '12px' : '14px'
  const pad = compact ? '4px 8px' : '10px 12px'
  const field = { padding: pad, borderRadius: compact ? theme.radius.sm : theme.radius.md, border: `1px solid ${theme.border}`, fontSize: font, background: 'white', color: theme.navy, minWidth: 0 }
  const btn = (primary) => ({
    padding: compact ? '4px 10px' : '8px 14px', borderRadius: theme.radius.md, fontSize: compact ? '12px' : '13px', fontWeight: 700, cursor: busy ? 'default' : 'pointer',
    border: primary ? 'none' : `1px solid ${theme.border}`, background: primary ? theme.tealDeep : 'white', color: primary ? 'white' : theme.gray600,
  })

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6, minWidth: 0 }}>
      {!compact && <label htmlFor={creating ? nameId : selectId} style={{ fontSize: '13px', fontWeight: 700, color: theme.navy }}>{label}</label>}
      {!creating ? (
        <select id={selectId} value={value || ''} onChange={pick} aria-label={compact ? (ariaLabel || label) : undefined} style={{ ...field, width: compact ? 'auto' : '100%' }}>
          {!value && <option value='' disabled>Choose a category</option>}
          {options.map((c) => <option key={c} value={c}>{c}</option>)}
          <option value={CREATE}>+ Create new category…</option>
        </select>
      ) : (
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
          <input id={nameId} ref={nameRef} value={name} maxLength={MAX_CATEGORY_LENGTH} placeholder='e.g. Blood tonics'
            onChange={(e) => { setName(e.target.value); if (error) setError('') }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') { e.preventDefault(); save() }
              if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); cancel() }
            }}
            aria-label={compact ? `New category name${ariaLabel ? ' (' + ariaLabel + ')' : ''}` : undefined}
            aria-invalid={error ? true : undefined} aria-describedby={error ? errorId : undefined}
            style={{ ...field, flex: '1 1 160px' }} />
          <button type='button' onClick={save} disabled={busy} aria-busy={busy || undefined} style={{ ...btn(true), display: 'inline-flex', alignItems: 'center', gap: 4 }}>
            <Plus size={compact ? 12 : 14} aria-hidden='true' /> {busy ? 'Adding…' : 'Add category'}
          </button>
          <button type='button' onClick={cancel} disabled={busy} style={btn(false)}>Cancel</button>
        </div>
      )}
      {error && <div id={errorId} role='alert' style={{ fontSize: '12px', fontWeight: 600, color: theme.danger }}>{error}</div>}
      {note && !error && <div role='status' style={{ fontSize: '12px', color: theme.tealDeep }}>{note}</div>}
    </div>
  )
}
