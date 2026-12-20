// The "Stock confirmed this week" box (A147 follow-up): only where it filters (MED Market), off by default, counted as
// an active filter when on, and described for screen readers.
import { render, screen, fireEvent } from '@testing-library/react'
import FilterSheet from './FilterSheet'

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
