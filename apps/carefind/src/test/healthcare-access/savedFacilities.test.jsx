// Phase 8: saving a facility. Private to the patient; listings read back through the public view; nothing offered
// before the table exists.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import SaveFacilityButton from '../../components/SaveFacilityButton.jsx'
import { createSavedFacilitiesRepository } from '../../modules/healthcare-discovery/repositories/savedFacilitiesRepository.js'

function client(results) {
  const calls = []
  return {
    calls,
    from: (table) => {
      const call = { table, ops: [] }
      calls.push(call)
      const b = new Proxy({}, {
        get: (_t, op) => {
          if (op === 'then') return (res) => Promise.resolve(results[`${table}:${call.ops[0]?.[0]}`] ?? { data: [], error: null }).then(res)
          return (...args) => { call.ops.push([op, ...args]); return b }
        },
      })
      return b
    },
  }
}

describe('savedFacilitiesRepository', () => {
  it('saves for the signed-in patient and treats "already saved" as saved', async () => {
    const c = client({ 'saved_facilities:insert': { data: null, error: { code: '23505' } } })
    const r = createSavedFacilitiesRepository({ client: c })
    expect(await r.save('u1', 'b1')).toEqual({ unavailable: false })
    expect(c.calls[0].ops[0]).toEqual(['insert', { user_id: 'u1', business_id: 'b1' }])
  })
  it('reports "unavailable" before the table exists, and rethrows other errors', async () => {
    const missing = createSavedFacilitiesRepository({ client: client({ 'saved_facilities:select': { data: null, error: { code: '42P01' } } }) })
    expect(await missing.list('u1')).toEqual({ unavailable: true })
    expect(await missing.isSaved('u1', 'b1')).toBe(false)
    const broken = createSavedFacilitiesRepository({ client: client({ 'saved_facilities:delete': { data: null, error: { code: '500' } } }) })
    await expect(broken.unsave('u1', 'b1')).rejects.toEqual({ code: '500' })
  })
  it('lists newest first through the public view and drops listings that are gone', async () => {
    const r = createSavedFacilitiesRepository({ client: client({
      'saved_facilities:select': { data: [{ business_id: 'b2', created_at: '2026-12-02' }, { business_id: 'gone', created_at: '2026-12-01' }], error: null },
      'carefind_businesses:select': { data: [{ id: 'b2', name: 'Yaba Lab' }], error: null },
    }) })
    expect(await r.list('u1')).toEqual({ unavailable: false, facilities: [{ id: 'b2', name: 'Yaba Lab', saved_at: '2026-12-02' }] })
  })
})

describe('SaveFacilityButton', () => {
  const repo = (over = {}) => ({ isSaved: vi.fn(async () => false), save: vi.fn(async () => ({ unavailable: false })), unsave: vi.fn(async () => ({ unavailable: false })), ...over })
  const wrap = (el) => render(<MemoryRouter>{el}</MemoryRouter>)
  beforeEach(() => vi.spyOn(console, 'error').mockImplementation(() => {}))

  it('asks a signed-out visitor to sign in', () => {
    wrap(<SaveFacilityButton user={null} businessId="b1" repository={repo()} />)
    expect(screen.getByRole('link', { name: /Sign in to save/ })).toHaveAttribute('href', '/login')
  })
  it('saves and unsaves, and links to the list once saved', async () => {
    const r = repo()
    wrap(<SaveFacilityButton user={{ id: 'u1' }} businessId="b1" repository={r} />)
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByRole('button', { name: 'Saved' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('link', { name: 'Your saved facilities' })).toHaveAttribute('href', '/care/saved')
    fireEvent.click(screen.getByRole('button', { name: 'Saved' }))
    await screen.findByRole('button', { name: 'Save' })
    expect(r.save).toHaveBeenCalledWith('u1', 'b1')
    expect(r.unsave).toHaveBeenCalledWith('u1', 'b1')
  })
  it('says when saving failed', async () => {
    wrap(<SaveFacilityButton user={{ id: 'u1' }} businessId="b1" repository={repo({ save: vi.fn(async () => { throw new Error('x') }) })} />)
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not update your saved facilities')
  })
  it('disappears when saving is not switched on yet', async () => {
    const { container } = wrap(<SaveFacilityButton user={{ id: 'u1' }} businessId="b1" repository={repo({ save: vi.fn(async () => ({ unavailable: true })) })} />)
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(container).toBeEmptyDOMElement())
  })
})
