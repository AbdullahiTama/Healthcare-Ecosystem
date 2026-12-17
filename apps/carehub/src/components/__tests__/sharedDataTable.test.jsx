import React from 'react'
import { createRoot } from 'react-dom/client'
import { act } from 'react-dom/test-utils'
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { DataTable, Pager } from '@care-ecosystem/design-system/components/ui'

const COLUMNS = [
  { key: 'name', label: 'Name', sortable: true },
  { key: 'qty', label: 'Qty', sortable: true, align: 'right' },
]

const ROWS = [
  { id: 1, name: 'Bandages', qty: 3 },
  { id: 2, name: 'Saline', qty: 12 },
  { id: 3, name: 'Tape', qty: 8 },
]

describe('design-system DataTable', () => {
  let host
  let root

  beforeEach(() => {
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  })

  afterEach(async () => {
    await act(async () => { root.unmount() })
    host.remove()
  })

  it('renders a table with sortable aria-sort headers and injects the row-hover rule once', async () => {
    await act(async () => { root.render(<DataTable rows={ROWS} columns={COLUMNS} />) })
    const rows = host.querySelectorAll('tbody tr')
    expect(rows.length).toBe(3)
    expect(rows[0].textContent).toContain('Bandages')
    const nameHeader = [...host.querySelectorAll('th')].find((t) => t.textContent.includes('Name'))
    expect(nameHeader.getAttribute('aria-sort')).toBe('none')
    const tags = Array.from(document.querySelectorAll('style#ds-data-row-styles'))
    expect(tags.length).toBe(1)
    expect(tags[0].textContent).toContain('.ds-data-row:hover td')
  })

  it('sorts ascending then descending when a sortable header is clicked', async () => {
    await act(async () => { root.render(<DataTable rows={ROWS} columns={COLUMNS} />) })
    const nameHeader = [...host.querySelectorAll('th')].find((t) => t.textContent.includes('Name'))
    // The sort control is a real button inside the header cell, so it is in the tab order and works from the keyboard.
    const sortButton = nameHeader.querySelector('button')
    expect(sortButton).not.toBeNull()
    expect(sortButton.getAttribute('type')).toBe('button')
    await act(async () => { sortButton.dispatchEvent(new MouseEvent('click', { bubbles: true })) })
    let cells = [...host.querySelectorAll('tbody tr')].map((r) => r.textContent.trim())
    expect(cells[0]).toContain('Bandages')
    expect(nameHeader.getAttribute('aria-sort')).toBe('ascending')
    await act(async () => { sortButton.dispatchEvent(new MouseEvent('click', { bubbles: true })) })
    cells = [...host.querySelectorAll('tbody tr')].map((r) => r.textContent.trim())
    expect(cells[0]).toContain('Tape')
    expect(nameHeader.getAttribute('aria-sort')).toBe('descending')
  })

  it('paginates with controlled page props and a "first to last of total" footer', async () => {
    let page = 0
    const setPage = (p) => { page = p }
    await act(async () => { root.render(<DataTable rows={ROWS} columns={COLUMNS} page={page} setPage={setPage} pageSize={2} />) })
    expect(host.querySelectorAll('tbody tr').length).toBe(2)
    expect(host.textContent).toContain('1 to 2 of 3')
    const next = host.querySelector('button[aria-label="Next page"]')
    await act(async () => { next.dispatchEvent(new MouseEvent('click', { bubbles: true })) })
    expect(page).toBe(1)
  })

  describe('at phone width', () => {
    let width
    beforeEach(() => { width = window.innerWidth; window.innerWidth = 375 })
    afterEach(() => { window.innerWidth = width })

    it('shows Previous / Next under the card list (it had none, so only the first page was reachable)', async () => {
      let page = 0
      const setPage = (p) => { page = p }
      await act(async () => { root.render(<DataTable rows={ROWS} columns={COLUMNS} page={page} setPage={setPage} pageSize={2} />) })
      expect(host.querySelectorAll('table').length).toBe(0)
      expect(host.textContent).toContain('1 to 2 of 3')
      expect(host.textContent).toContain('Bandages')
      expect(host.textContent).not.toContain('Tape')
      const next = host.querySelector('button[aria-label="Next page"]')
      const prev = host.querySelector('button[aria-label="Previous page"]')
      expect(prev.disabled).toBe(true)
      await act(async () => { next.dispatchEvent(new MouseEvent('click', { bubbles: true })) })
      expect(page).toBe(1)
      await act(async () => { root.render(<DataTable rows={ROWS} columns={COLUMNS} page={page} setPage={setPage} pageSize={2} />) })
      expect(host.textContent).toContain('3 to 3 of 3')
      expect(host.textContent).toContain('Tape')
      expect(host.querySelector('button[aria-label="Next page"]').disabled).toBe(true)
      await act(async () => { host.querySelector('button[aria-label="Previous page"]').dispatchEvent(new MouseEvent('click', { bubbles: true })) })
      expect(page).toBe(0)
    })

    it('gives the page buttons a finger-sized target', async () => {
      await act(async () => { root.render(<DataTable rows={ROWS} columns={COLUMNS} page={0} setPage={() => {}} pageSize={2} />) })
      expect(host.querySelector('button[aria-label="Next page"]').style.minHeight).toBe('40px')
    })
  })

  it('keeps a page that still has rows after a delete, and shows the last page when it no longer exists', async () => {
    const many = Array.from({ length: 7 }, (_, i) => ({ id: i + 1, name: 'Item ' + (i + 1), qty: i }))
    let page = 2
    const setPage = (p) => { page = p }
    await act(async () => { root.render(<DataTable rows={many} columns={COLUMNS} page={page} setPage={setPage} pageSize={3} />) })
    expect(host.textContent).toContain('7 to 7 of 7')
    // The only row on page 3 is deleted: page 3 no longer exists, page 2 is shown and Previous goes to page 1.
    await act(async () => { root.render(<DataTable rows={many.slice(0, 6)} columns={COLUMNS} page={page} setPage={setPage} pageSize={3} />) })
    expect(host.textContent).toContain('4 to 6 of 6')
    await act(async () => { host.querySelector('button[aria-label="Previous page"]').dispatchEvent(new MouseEvent('click', { bubbles: true })) })
    expect(page).toBe(0)
  })

  it('renders skeleton rows while loading and the empty state when there are no rows', async () => {
    await act(async () => { root.render(<DataTable rows={ROWS} columns={COLUMNS} loading />) })
    expect(host.querySelectorAll('table').length).toBe(0)
    expect(host.querySelectorAll('div[style*="ds-pulse"]').length).toBeGreaterThan(0)
    await act(async () => { root.render(<DataTable rows={[]} columns={COLUMNS} />) })
    expect(host.textContent).toContain('Nothing here yet')
  })

  it('renders an error state with retry', async () => {
    const onRetry = () => { retried = true }
    let retried = false
    await act(async () => { root.render(<DataTable rows={ROWS} columns={COLUMNS} error="Load failed" onRetry={onRetry} />) })
    expect(host.textContent).toContain('Load failed')
    const retry = [...host.querySelectorAll('button')].find((b) => b.textContent.toLowerCase().includes('retry'))
    await act(async () => { retry.dispatchEvent(new MouseEvent('click', { bubbles: true })) })
    expect(retried).toBe(true)
  })

  it('renders the cards variant with per-row actions and a sort chip bar', async () => {
    await act(async () => {
      root.render(<DataTable rows={ROWS} columns={COLUMNS} variant="cards" actions={(row) => <button>Edit</button>} />)
    })
    expect(host.textContent).toContain('Bandages')
    expect(host.querySelectorAll('button').length).toBe(5)
    expect([...host.querySelectorAll('button')].filter((b) => b.textContent === 'Edit').length).toBe(3)
  })

  // Owner review 2026-12-01, item 2: 25 / 50 / 100 / 200 / Custom / All on every paged table.
  describe('rows per page', () => {
    const MANY = Array.from({ length: 260 }, (_, i) => ({ id: i + 1, name: 'Item ' + String(i + 1).padStart(3, '0'), qty: i }))
    const select = () => host.querySelector('select')
    const bodyRows = () => host.querySelectorAll('tbody tr').length
    const choose = async (value) => {
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(select(), value)
        select().dispatchEvent(new Event('change', { bubbles: true }))
      })
    }
    const typeCustom = async (value) => {
      const input = host.querySelector('input[aria-label="Custom number of rows per page"]')
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, value)
        input.dispatchEvent(new Event('input', { bubbles: true }))
      })
    }
    const clickText = async (text) => {
      const b = [...host.querySelectorAll('button')].find((x) => x.textContent === text)
      await act(async () => { b.dispatchEvent(new MouseEvent('click', { bubbles: true })) })
    }

    it('offers 25, 50, 100, 200, Custom and All, labelled, starting at the table default', async () => {
      await act(async () => { root.render(<DataTable rows={MANY} columns={COLUMNS} pageSize={50} />) })
      expect([...select().options].map((o) => o.textContent)).toEqual(['25', '50', '100', '200', 'Custom', 'All'])
      expect(select().value).toBe('50')
      expect(host.querySelector('label[for="' + select().id + '"]').textContent).toBe('Rows per page')
      expect(bodyRows()).toBe(50)
    })

    it('each preset shows that many rows and pages correctly', async () => {
      await act(async () => { root.render(<DataTable rows={MANY} columns={COLUMNS} pageSize={25} />) })
      for (const n of [25, 50, 100, 200]) {
        await choose(String(n))
        expect(bodyRows()).toBe(n)
        expect(host.textContent).toContain('1 to ' + n + ' of 260')
      }
      // 200 per page: two pages, the second holds the last 60.
      await act(async () => { host.querySelector('button[aria-label="Next page"]').dispatchEvent(new MouseEvent('click', { bubbles: true })) })
      expect(bodyRows()).toBe(60)
      expect(host.textContent).toContain('201 to 260 of 260')
    })

    it('All shows every row with no Previous / Next', async () => {
      await act(async () => { root.render(<DataTable rows={MANY} columns={COLUMNS} pageSize={25} />) })
      await choose('all')
      expect(bodyRows()).toBe(260)
      expect(host.textContent).toContain('All 260 shown')
      expect(host.querySelector('button[aria-label="Next page"]')).toBeNull()
    })

    it('Custom takes a whole number, pages by it, and can be changed again', async () => {
      const sizes = []
      await act(async () => { root.render(<DataTable rows={MANY} columns={COLUMNS} pageSize={25} onPageSizeChange={(s) => sizes.push(s)} />) })
      await choose('custom')
      await typeCustom('30')
      await clickText('Apply')
      expect(bodyRows()).toBe(30)
      expect(host.textContent).toContain('1 to 30 of 260')
      expect([...select().options].find((o) => o.value === 'custom').textContent).toBe('Custom (30)')
      await act(async () => { host.querySelector('button[aria-label="Next page"]').dispatchEvent(new MouseEvent('click', { bubbles: true })) })
      expect(host.textContent).toContain('31 to 60 of 260')
      await clickText('Change')
      await typeCustom('70')
      const input = host.querySelector('input[aria-label="Custom number of rows per page"]')
      await act(async () => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })) })
      expect(bodyRows()).toBe(70)
      expect(sizes).toEqual([30, 70])
    })

    it('refuses a custom size that is not a whole number, says why, and keeps the current size', async () => {
      await act(async () => { root.render(<DataTable rows={MANY} columns={COLUMNS} pageSize={25} />) })
      await choose('custom')
      await typeCustom('12.5')
      await clickText('Apply')
      const alert = host.querySelector('[role="alert"]')
      expect(alert.textContent).toContain('whole number')
      const input = host.querySelector('input[aria-label="Custom number of rows per page"]')
      expect(input.getAttribute('aria-invalid')).toBe('true')
      expect(input.getAttribute('aria-describedby')).toBe(alert.id)
      expect(bodyRows()).toBe(25)
      await clickText('Cancel')
      expect(host.querySelector('input[aria-label="Custom number of rows per page"]')).toBeNull()
      expect(select().value).toBe('25')
    })

    it('changing the size keeps the first row on screen (row 51 stays in view)', async () => {
      let page = 2
      const setPage = (p) => { page = p }
      const draw = async () => { await act(async () => { root.render(<DataTable rows={MANY} columns={COLUMNS} page={page} setPage={setPage} pageSize={25} />) }) }
      await draw()
      expect(host.textContent).toContain('51 to 75 of 260')
      await choose('50')
      expect(page).toBe(1)
      await draw()
      expect(host.textContent).toContain('51 to 100 of 260')
    })

    it('without page props the table pages itself and goes back to the first page when the rows change', async () => {
      await act(async () => { root.render(<DataTable rows={MANY} columns={COLUMNS} pageSize={25} />) })
      await act(async () => { host.querySelector('button[aria-label="Next page"]').dispatchEvent(new MouseEvent('click', { bubbles: true })) })
      expect(host.textContent).toContain('26 to 50 of 260')
      await act(async () => { root.render(<DataTable rows={MANY.slice(0, 100)} columns={COLUMNS} pageSize={25} />) })
      expect(host.textContent).toContain('1 to 25 of 100')
    })

    it('a short list (no more rows than the smallest size) shows no pager', async () => {
      await act(async () => { root.render(<DataTable rows={MANY.slice(0, 20)} columns={COLUMNS} pageSize={25} />) })
      expect(select()).toBeNull()
      expect(bodyRows()).toBe(20)
    })

    it('the phone card list has the same control', async () => {
      const width = window.innerWidth
      window.innerWidth = 375
      try {
        await act(async () => { root.render(<DataTable rows={MANY} columns={COLUMNS} pageSize={25} />) })
        expect(host.querySelectorAll('table').length).toBe(0)
        await choose('100')
        expect(host.textContent).toContain('1 to 100 of 260')
      } finally { window.innerWidth = width }
    })
  })
})

// Open-ended lists (no count from the server): the range has no "of N" and Next follows hasMore.
describe('Pager without a total', () => {
  let host, root
  beforeEach(() => { host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host) })
  afterEach(async () => { await act(async () => { root.unmount() }); host.remove() })
  const draw = async (props) => { await act(async () => { root.render(<Pager total={null} page={0} size={50} onPageChange={() => {}} onSizeChange={() => {}} {...props} />) }) }

  it('reads "1 to 50" and offers Next while the server has more', async () => {
    await draw({ shownCount: 50, hasMore: true })
    expect(host.textContent).toContain('1 to 50')
    expect(host.textContent).not.toContain(' of ')
    expect(host.querySelector('button[aria-label="Next page"]').disabled).toBe(false)
  })

  it('on the last page Next is not offered; Previous is', async () => {
    await draw({ page: 2, shownCount: 7, hasMore: false })
    expect(host.textContent).toContain('101 to 107')
    expect(host.querySelector('button[aria-label="Next page"]').disabled).toBe(true)
    expect(host.querySelector('button[aria-label="Previous page"]').disabled).toBe(false)
  })

  it('a short single page shows no pager', async () => {
    await draw({ shownCount: 10, hasMore: false })
    expect(host.querySelector('nav')).toBeNull()
  })
})
