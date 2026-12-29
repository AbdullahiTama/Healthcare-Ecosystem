// GET /api/medicine-safety: whether the server can use VigiAccess. { state }, and nothing else: no figures, no secrets.
// Any signed-in user may ask. The flag is read as that user, through get_pv_feature_flags (carehub_20270451).
import { userClientFor } from '../_lib/userClient.js'
import { VIGIACCESS_FLAG, createVigiAccessProvider } from '../_lib/vigiAccess.js'

export function createMedicineSafetyHandler({ clientFor = userClientFor, env = process.env } = {}) {
  return async function medicineSafety(req, res) {
    if (req.method !== 'GET') return res.status(405).json({ error: 'method_not_allowed' })
    const token = String(req.headers?.authorization || '').replace(/^Bearer\s+/i, '').trim()
    if (!token) return res.status(401).json({ error: 'not_logged_in' })
    const client = clientFor(token, env)
    const { data: auth, error } = await client.auth.getUser(token)
    if (error || !auth?.user) return res.status(401).json({ error: 'not_logged_in' })
    // An unread flag is an off flag.
    const { data: flags, error: flagError } = await client.rpc('get_pv_feature_flags')
    if (flagError) console.warn('[medicine-safety] flags unavailable', flagError.code || '')
    res.setHeader('Cache-Control', 'no-store')
    return res.status(200).json(createVigiAccessProvider({ enabled: flags?.[VIGIACCESS_FLAG] === true, env }).status())
  }
}
export default createMedicineSafetyHandler()
