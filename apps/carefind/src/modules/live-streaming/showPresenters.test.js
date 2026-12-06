import { describe, it, expect } from 'vitest'
import { showPresenters } from './showPresenters.js'

describe('showPresenters (gifts in a live show, A86)', () => {
  it('the host, then the guest, by name', () => {
    expect(showPresenters({ host_id: 'h1', host: { full_name: 'Ada Obi' }, guest_id: 'g1', guest: { full_name: '', display_name: 'dan' } }))
      .toEqual([{ id: 'h1', name: 'Ada Obi', role: 'host' }, { id: 'g1', name: 'dan', role: 'guest' }])
  })
  it('a show without a guest has only its host; a missing profile still names the role', () => {
    expect(showPresenters({ host_id: 'h1', host: null, guest_id: null })).toEqual([{ id: 'h1', name: 'Host', role: 'host' }])
    expect(showPresenters({ host_id: 'h1', guest_id: 'g1' })[1]).toEqual({ id: 'g1', name: 'Guest', role: 'guest' })
  })
  it('nothing to show, nobody to gift', () => {
    expect(showPresenters(null)).toEqual([])
  })
})
