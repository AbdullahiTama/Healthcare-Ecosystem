// The SMS providers this code can talk to, by sms_providers.key. Adding one: write its adapter (the contract is described in
// sendozi.js), add it here, and insert its sms_providers row in a migration. The fake used by tests is passed in by the tests; it is
// never listed here, and the database refuses the keys "fake", "mock" and "test".
import { sendozi } from './sendozi.js'

export const adapters = { sendozi }
export const liveSendingAllowed = (env = process.env) => env.SMS_LIVE_SENDING === 'on'
