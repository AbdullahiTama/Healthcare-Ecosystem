import { describe, it, expect } from 'vitest'
import { canAdvanceOrder, nextFulfilmentSteps } from './orderFulfilment.js'

describe('order fulfilment moves', () => {
  it('offers only forward steps for a paid order', () => {
    expect(nextFulfilmentSteps({ status: 'packed', payment_status: 'paid' })).toEqual(['at_pickup_station', 'ready_for_pickup', 'in_transit', 'delivered'])
  })
  it('offers nothing for an unpaid, finished or money-state order', () => {
    expect(nextFulfilmentSteps({ status: 'paid', payment_status: 'pending' })).toEqual([])
    expect(nextFulfilmentSteps({ status: 'delivered', payment_status: 'paid' })).toEqual([])
    expect(nextFulfilmentSteps({ status: 'refund_requested', payment_status: 'paid' })).toEqual([])
  })
  it('never allows paid as a target', () => {
    expect(canAdvanceOrder({ status: 'pending_payment', payment_status: 'paid' }, 'paid')).toBe(false)
  })
  it('treats the two pickup steps as one', () => {
    expect(canAdvanceOrder({ status: 'at_pickup_station', payment_status: 'paid' }, 'ready_for_pickup')).toBe(false)
  })
})
