import { useCallback } from 'react'
import { useCreateClient } from '../../hooks/queries'
import { isDuplicateError } from '../../lib/dbErrors'

// sbFetch wraps database refusals as "Supabase error (<status>): <message>"; the person sees the message only.
export const cleanServerError = (e) => String(e?.message || e).replace(/^Supabase error \(\d{3}\):\s*/, '')

// Adding a customer without leaving the current task: the POS till (credit sale, "Add customer") and the sales edit
// form (linking a corrected sale to a new customer). Returns `addCustomer(fields)`, the `onCreate` that
// NewCustomerForm and CustomerPicker expect: it saves the client through the shared client mutation (so the new row
// is in every client list at once), resolves to the saved record, and throws an Error with a sentence for the person
// otherwise. `scope` only names the caller in the logs.
export function useAddCustomer(brandId, scope = 'pos') {
  const { mutateAsync } = useCreateClient(brandId)
  return useCallback(async (fields) => {
    try {
      const rows = await mutateAsync(fields)
      const created = Array.isArray(rows) ? rows[0] : rows
      if (!created?.id) throw new Error('The customer was not saved.')
      console.info(`[${scope}] customer added`, { id: created.id })
      return created
    } catch (e) {
      console.error(`[${scope}] add customer failed:`, e)
      if (isDuplicateError(e)) throw new Error('A customer with this phone number already exists. Search for them instead.')
      throw new Error(cleanServerError(e))
    }
  }, [mutateAsync, scope])
}
