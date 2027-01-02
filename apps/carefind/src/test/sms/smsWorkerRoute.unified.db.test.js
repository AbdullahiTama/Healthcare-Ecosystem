// @vitest-environment node
// smsWorkerRoute.db.test.js once more, after the switch-over: same engine, same rules, money in the one business wallet.
// Tests of the closed ways to buy SMS credit skip themselves; what replaced them is tested in ../wallet.
import { vi } from 'vitest'

vi.hoisted(() => { process.env.SMS_UNIFIED = '1' })
import './smsWorkerRoute.db.test.js'
