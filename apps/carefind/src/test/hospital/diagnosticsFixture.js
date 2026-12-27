// The hospital database with carehub_20270436 (and later diagnostic migrations): the live sales columns the charges use,
// the real sale_items_array and the real unit conversion of carehub_20270432. The sale functions themselves (editing and
// deleting a sale) are tested in scripts/db-tests/diagnosticSales.pglite.mjs.
import { read } from '../debts/debtsFixture'
import { createHospitalDb, BIZ, LAB, OWNER, LAB_OWNER, PRODUCT, USERS } from './hospitalFixture'
import { actor, j } from './reportsFixture'

const part = (sql, from, to) => { const i = sql.indexOf(from); return sql.slice(i, sql.indexOf(to, i) + to.length) }
export const DIAGNOSTICS = read('carehub_20270436_diagnostic_operations.sql')

export async function createDiagnosticsDb(extra = []) {
  const db = await createHospitalDb({ upTo: 'extended' })
  await db.exec(`
    alter table sales add column business_id uuid, add column txn_no text, add column items jsonb default '[]', add column status text, add column is_on_hold boolean default false,
      add column balance numeric default 0, add column refunded_amount numeric default 0, add column total numeric default 0;
    alter table sales enable row level security;
    create policy "sales of own business" on sales for all using (business_id in (select current_business_ids())) with check (business_id in (select current_business_ids()));
    grant select, insert, update on sales to authenticated;
    insert into auth.users (id, email) select (u.value #>> '{}')::uuid, u.key from jsonb_each('${JSON.stringify(USERS)}'::jsonb) u on conflict do nothing;`)
  await db.exec(part(read('carehub_20261216_sales_owner_corrections.sql'), 'CREATE OR REPLACE FUNCTION public.sale_items_array', 'END $$;'))
  const units = read('carehub_20270432_product_units.sql')
  await db.exec(part(units, 'CREATE TABLE IF NOT EXISTS public.product_units', '\n);'))
  await db.exec(part(units, 'CREATE OR REPLACE FUNCTION public.product_unit_entry', '\nEND $$;'))
  for (const m of [DIAGNOSTICS, ...extra]) { await db.exec(m); await db.exec(m) }  // each applies twice
  const act = actor(db)
  const one = async (who, sql) => { const r = await act(who, sql); if (r.error) throw new Error(r.error + '\n' + sql); return Object.values(r.rows[0] || {})[0] }
  const service = (def, who = OWNER, biz = BIZ) => one(who, `select (save_diagnostic_service('${biz}', ${j(def)})).id`)
  const config = async (key, def, who = OWNER, biz = BIZ) => {
    const id = await one(who, `select hospital_config_create_draft('${biz}', 'terminology', '${key}', ${j(def)}, 't') ->> 'id'`)
    await one(who, `select hospital_config_transition('${id}', 'approve')::text`)
    return one(who, `select hospital_config_transition('${id}', 'activate') ->> 'status'`)
  }
  return { db, act, one, service, config }
}
export { BIZ, LAB, OWNER, LAB_OWNER, PRODUCT, j }
