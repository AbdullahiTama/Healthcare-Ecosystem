import { describe, it, expect, vi } from 'vitest'
import { onlyAfterUpdate } from './databaseUpdate'
import { isMissingObject } from './dbErrors'

const NEW = ['my_notification_feed', 'my_notification_counts', 'mark_notification_category_read', 'get_markup_defaults', 'product_price_origins', 'apply_bulk_price_update', 'external_transfer_summary', 'get_external_transfers', 'save_external_transfer', 'get_incoming_external_transfers']
const db = (category) => vi.fn(async (path) => (path.startsWith('rpc/notification_category') ? category() : 'ok'))

describe('functions of the December 2026 update', () => {
  it('without the update none is called, the answer reads as missing, and the question is asked once', async () => {
    let t = 0; const request = db(() => 'inventory'); const guarded = onlyAfterUpdate(request, () => t)
    const errors = await Promise.all(NEW.map((f) => guarded('rpc/' + f, {}).catch((e) => e)))
    expect(errors.every((e) => isMissingObject(e))).toBe(true)
    expect(request).toHaveBeenCalledTimes(1)
    t = 9 * 60000; await guarded('rpc/my_notification_feed').catch(() => {}); expect(request).toHaveBeenCalledTimes(1)
    t = 11 * 60000; await guarded('rpc/my_notification_feed').catch(() => {}); expect(request).toHaveBeenCalledTimes(2)
  })
  it('with the update they are called and it is not asked again', async () => {
    const request = db(() => 'expiry'); const guarded = onlyAfterUpdate(request)
    for (const f of NEW) expect(await guarded('rpc/' + f)).toBe('ok')
    expect(request).toHaveBeenCalledTimes(NEW.length + 1)
  })
  it('everything else goes straight through; a failed question counts as not installed', async () => {
    const request = db(() => { throw new Error('timeout') }); const guarded = onlyAfterUpdate(request)
    for (const p of ['rpc/my_notifications?p_business_id=b', 'rpc/mark_notifications_read', 'staff_notifications?x', 'stock_batches?x']) expect(await guarded(p)).toBe('ok')
    expect(request).toHaveBeenCalledTimes(4)
    expect(isMissingObject(await guarded('rpc/my_notification_feed').catch((e) => e))).toBe(true)
  })
})
