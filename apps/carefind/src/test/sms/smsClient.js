// supabase-js, reduced to what the server uses, over PGlite: rpc with named arguments, and a few table calls. For tests only.
export async function smsClient(db) {
  const types = {}
  for (const r of (await db.query(`select p.proname, p.proargnames as names, array(select format_type(x, null) from unnest(p.proargtypes) with ordinality u(x, o) order by o) as kinds from pg_proc p where p.pronamespace = 'public'::regnamespace and (p.proname like 'sms\\_%' or p.proname in ('settle_payment_intent', 'record_payment_provider_fee', 'get_withdrawal_pin', 'verify_withdrawal_pin'))`)).rows) types[r.proname] = Object.fromEntries(r.kinds.map((k, i) => [r.names[i], k]))
  const callRpc = async (name, args = {}, email = null) => {
    const keys = Object.keys(args)
    if (email) { await db.query(`select set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-0000000000aa', false), set_config('request.jwt.claim.email', $1, false)`, [email]); await db.exec('set role authenticated') } else await db.exec('set role service_role')
    try {
      const r = await db.query(`select ${name}(${keys.map((k, i) => `${k} => $${i + 1}::${types[name][k]}`).join(', ')}) r`, keys.map((k) => (types[name][k] === 'jsonb' && args[k] != null ? JSON.stringify(args[k]) : args[k])))
      return { data: r.rows[0].r, error: null }
    } catch (e) { return { data: null, error: { code: e.code, message: e.message } } } finally { await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false), set_config('request.jwt.claim.email', '', false)`) }
  }
  const table = (name) => {
    const where = []; let set = null, insert = null
    const run = async (single) => {
      const vals = []; const p = (v) => { vals.push(v !== null && typeof v === 'object' && !(v instanceof Date) ? JSON.stringify(v) : v); return `$${vals.length}` }
      try {
        const sql = insert ? `insert into ${name} (${Object.keys(insert)}) values (${Object.values(insert).map(p)}) returning *`
          : set ? `update ${name} set ${Object.entries(set).map(([k, v]) => `${k} = ${p(v)}`)} ${where.length ? 'where ' + where.map(([k, v]) => (Array.isArray(v) ? `${k} = any(string_to_array(${p(v.join(','))}, ','))` : `${k} = ${p(v)}`)).join(' and ') : ''} returning *`
            : `select * from ${name} ${where.length ? 'where ' + where.map(([k, v]) => `${k} = ${p(v)}`).join(' and ') : ''}`
        const rows = (await db.query(sql, vals)).rows.map((r) => ({ ...r, ...(r.expected_amount != null ? { expected_amount: Number(r.expected_amount) } : {}) }))
        return { data: single ? rows[0] ?? null : rows, error: null }
      } catch (e) { return { data: null, error: { code: e.code, message: e.message } } }
    }
    const b = { select: () => b, eq: (k, v) => { where.push([k, v]); return b }, in: (k, v) => { where.push([k, v]); return b }, is: () => b, limit: () => b, insert: (v) => { insert = v; return b }, update: (v) => { set = v; return b }, maybeSingle: () => run(true), single: () => run(true), then: (ok, no) => run(false).then(ok, no) }
    return b
  }
  return { callRpc, service: { rpc: (n, a) => callRpc(n, a), from: table } }
}
