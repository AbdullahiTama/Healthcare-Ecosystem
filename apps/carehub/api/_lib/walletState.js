// Whether the one business wallet is in use (carehub_20270465, business_wallet_cutover) and the limits for adding money.
// financial_config was there long before that migration, so asking it is safe on a database without it; the settings table is
// read only once the answer is yes.
export const DEFAULT_LIMITS = { min_kobo: 10_000, max_kobo: 10_000_000 } // N100 to N100,000

export async function walletState(supabase) {
  const { data, error } = await supabase.from('financial_config').select('value').eq('key', 'business_wallet_cutover_epoch').maybeSingle()
  if (error) throw new Error(error.message)
  if (!(Number(data?.value) > 0)) return { unified: false, ...DEFAULT_LIMITS }
  const { data: s, error: failed } = await supabase.from('business_wallet_settings').select('min_topup_kobo, max_topup_kobo').maybeSingle()
  if (failed || !s) throw new Error(failed?.message || 'business_wallet_settings is empty')
  return { unified: true, min_kobo: Number(s.min_topup_kobo), max_kobo: Number(s.max_topup_kobo) }
}
