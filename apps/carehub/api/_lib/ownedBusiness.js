const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

// The business a wallet request is for: the verified owner's own, or one of its branches, each of which has its own wallet.
// `business` comes from verifyBusiness(). -> the business, or null when it is not theirs.
export async function ownedBusiness(supabase, business, requestedId) {
  if (requestedId == null || requestedId === business.id) return business
  if (!UUID.test(String(requestedId))) return null
  const { data, error } = await supabase.from('businesses').select('id, name, email, status, parent_business_id').eq('id', requestedId).eq('parent_business_id', business.id).maybeSingle()
  if (error) throw new Error(error.message)
  return data || null
}
