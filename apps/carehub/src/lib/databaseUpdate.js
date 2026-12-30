import { sbFetch } from '../services/supabase'

// The functions of carehub_20270455 to 20270458 are never called on a database without them. PostgREST answers a call to an unknown
// function by searching the whole schema for similar names, which took 4 to 40 seconds each on this database and slowed it for
// everyone (2026-12-30). Whether they exist is asked of notification_category(), which was there before and is cheap: it says
// 'expiry' once the last of the four is applied.
const NEW = /^rpc\/(my_notification_feed|my_notification_counts|mark_notification_category_read|(get|set)_markup_defaults|product_price_origins|(preview|apply)_bulk_price_update|get_bulk_price_updates|get_product_price_history|external_transfer_\w+|\w+_external_\w+)\b/
const RETRY_MS = 10 * 60 * 1000

export function onlyAfterUpdate(request, now = Date.now) {
  let installed = false, askedAt = -Infinity, asking = null
  const check = async () => {
    if (installed) return true
    if (asking) return asking
    if (now() - askedAt < RETRY_MS) return false
    askedAt = now()
    asking = Promise.resolve(request('rpc/notification_category?p_kind=product_expired')).then((c) => { installed = c === 'expiry'; return installed }, () => false).finally(() => { asking = null })
    return asking
  }
  return async (path, options) => {
    if (NEW.test(path) && !(await check())) throw new Error(`Could not find the function public.${path.slice(4)} in the schema cache (not called: the database update is not installed)`)
    return request(path, options)
  }
}

// One for the whole app, so the question is asked once.
export const sbFetchAfterUpdate = onlyAfterUpdate((...args) => sbFetch(...args))
