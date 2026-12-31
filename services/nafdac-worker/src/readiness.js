// May this worker submit? Every lock is separate and all must be open. The database switch is checked again by the database, at
// the claim and just before Submit.
import { NAFDAC_FORM_URL, NAFDAC_FORM_VERSION, openChecks } from '@care-ecosystem/shared-pharmacovigilance'

export function whyNotReady({ config, form, checks = openChecks(), formVersion = NAFDAC_FORM_VERSION, officialUrl = NAFDAC_FORM_URL }) {
  const reasons = []
  if (config.mode !== 'live') reasons.push('submission_mode_disabled')
  if (!form.verified) reasons.push('form_not_verified')
  if (form.version !== formVersion) reasons.push('mapping_is_for_another_form')
  if (checks.length) reasons.push(`open_checks:${checks.map((c) => c.id).join(',')}`)
  if (!form.submit || !form.confirmation) reasons.push('no_confirmation_known')
  if (config.formUrl !== officialUrl) reasons.push('not_the_official_form')
  return reasons
}
