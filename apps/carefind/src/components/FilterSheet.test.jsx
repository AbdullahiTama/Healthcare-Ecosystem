// The "Stock confirmed this week" box (A147 follow-up): only where it filters (MED Market), off by default, counted as
// an active filter when on, and described for screen readers.
import { render, screen, fireEvent, within } from '@testing-library/react'
import FilterSheet, { filterSheetActiveCount } from './FilterSheet'

const base = {
  open: true, onClose: () => {}, saleType: 'all', onSaleTypeChange: () => {}, priceMin: '', onPriceMinChange: () => {},
  priceMax: '', onPriceMaxChange: () => {}, category: 'all', onCategoryChange: () => {}, categories: [],
  showRxOnly: false, onShowRxOnlyChange: () => {}, sort: 'popular', onSortChange: () => {}, onClear: () => {},
}

describe('FilterSheet: stock confirmed this week', () => {
  it('is not offered where it would do nothing (no handler)', () => {
    render(<FilterSheet {...base} />)
    expect(screen.queryByRole('checkbox', { name: /Stock confirmed this week/ })).toBeNull()
  })

  it('is offered unticked, with its meaning, and reports changes', () => {
    const onChange = vi.fn()
    render(<FilterSheet {...base} confirmedOnly={false} onConfirmedOnlyChange={onChange} />)
    const box = screen.getByRole('checkbox', { name: /Stock confirmed this week/ })
    expect(box).not.toBeChecked()
    expect(box).toHaveAccessibleDescription('Only items whose seller updated the stock in the last 7 days')
    fireEvent.click(box)
    expect(onChange).toHaveBeenCalledWith(true)
  })
})

describe('FilterSheet: scope, dialog and controls', () => {
  it('is a labelled modal dialog; focus goes to Close on open and back to the opener on close; Escape closes', () => {
    const opener = document.createElement('button')
    document.body.appendChild(opener)
    opener.focus()
    const onClose = vi.fn()
    const { rerender } = render(<FilterSheet {...base} onClose={onClose} />)
    const dialog = screen.getByRole('dialog', { name: 'Filters' })
    expect(dialog).toHaveAttribute('aria-modal', 'true')
    expect(screen.getByRole('button', { name: 'Close filters' })).toHaveFocus()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)
    rerender(<FilterSheet {...base} open={false} onClose={onClose} />)
    expect(opener).toHaveFocus()
    opener.remove()
  })

  it('keeps focus where it is when the parent re-renders with a new onClose (typing a price)', () => {
    const { rerender } = render(<FilterSheet {...base} onClose={() => {}} />)
    const min = screen.getByLabelText('Minimum price')
    min.focus()
    rerender(<FilterSheet {...base} priceMin='5' onClose={() => {}} />)
    expect(screen.getByLabelText('Minimum price')).toHaveFocus()
  })

  it('the sale type says which one is chosen', () => {
    render(<FilterSheet {...base} saleType='wholesale' />)
    const group = screen.getByRole('group', { name: 'Sale type' })
    expect(within(group).getByRole('button', { name: 'Wholesale' })).toHaveAttribute('aria-pressed', 'true')
    expect(within(group).getByRole('button', { name: 'All' })).toHaveAttribute('aria-pressed', 'false')
  })

  it('price, category and sort have names from their visible labels', () => {
    render(<FilterSheet {...base} categories={['all', 'Pain']} />)
    expect(screen.getByRole('group', { name: 'Price range' })).toBeInTheDocument()
    expect(screen.getByRole('combobox', { name: 'Category' })).toBeInTheDocument()
    expect(screen.getByRole('combobox', { name: 'Sort by' })).toBeInTheDocument()
  })

  it('the price fields can shrink inside a narrow sheet (the 360px overflow)', () => {
    render(<FilterSheet {...base} />)
    for (const name of ['Minimum price', 'Maximum price']) expect(screen.getByLabelText(name).style.minWidth).toMatch(/^0(px)?$/)
  })

  it('scope "products": sale type only, titled for medicines', () => {
    render(<FilterSheet {...base} scope='products' confirmedOnly={false} onConfirmedOnlyChange={() => {}} />)
    expect(screen.getByRole('dialog', { name: 'Filter medicines' })).toBeInTheDocument()
    expect(screen.getByRole('group', { name: 'Sale type' })).toBeInTheDocument()
    expect(screen.queryByLabelText('Minimum price')).toBeNull()
    expect(screen.queryByRole('checkbox')).toBeNull()
    expect(screen.queryByRole('combobox')).toBeNull()
  })

  it('counts only the filters its scope offers', () => {
    const v = { saleType: 'retail', priceMin: '100', priceMax: '', category: 'all', showRxOnly: true, confirmedOnly: true, sort: 'newest' }
    expect(filterSheetActiveCount('shop', v)).toBe(5)
    expect(filterSheetActiveCount('products', v)).toBe(1)
    expect(filterSheetActiveCount('products', { ...v, saleType: 'all' })).toBe(0)
  })
})
