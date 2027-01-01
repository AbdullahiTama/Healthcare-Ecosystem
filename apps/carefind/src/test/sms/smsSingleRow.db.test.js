// @vitest-environment node
// Supabase refuses an UPDATE or DELETE without WHERE from its API ("safeupdate"), also inside a function. The test database does not, so the
// functions are read instead (carehub_20270464).
import { describe, it, expect, beforeAll } from 'vitest'
import { createSmsDatabase } from './smsHarness.js'

let db
beforeAll(async () => { db = await createSmsDatabase() }, 120_000)

const unguarded = (source) => [...source.replace(/--[^\n]*/g, '').matchAll(/\b(?:update\s+(?:public\.)?\w+(?:\s+\w+)?\s+set|delete\s+from)\s[^;]*;/gi)].map((m) => m[0]).filter((s) => !/\bwhere\b/i.test(s))

describe('updates that come through the API', () => {
  it('the check finds an update with no WHERE', () => { expect(unguarded('begin update public.t set a = 1; update t set a = 2 where id; end')).toEqual(['update public.t set a = 1;']) })
  it('no SMS function has one', async () => {
    const { rows } = await db.query(`select proname, prosrc from pg_proc where pronamespace = 'public'::regnamespace and proname ~ '^_?sms_|sms_recharge'`)
    expect(rows.length).toBeGreaterThan(60)
    expect(rows.flatMap((r) => unguarded(r.prosrc).map((s) => `${r.proname}: ${s.slice(0, 60)}`))).toEqual([])
  })
  it('the heartbeat is recorded', async () => {
    await db.query(`select sms_worker_heartbeat('started'), sms_worker_heartbeat('finished', '{"batches":1}')`)
    expect((await db.query('select run_started_at is not null and run_finished_at is not null and last_activity_at is not null as ok from sms_worker_state')).rows).toEqual([{ ok: true }])
  })
})
