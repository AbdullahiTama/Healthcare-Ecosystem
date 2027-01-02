// @vitest-environment node
// smsConcurrency.pg.test.js once more, after the switch-over. Runs only with PG_CONCURRENCY_URL.
import { vi } from 'vitest'

vi.hoisted(() => { process.env.SMS_UNIFIED = '1' })
import './smsConcurrency.pg.test.js'
