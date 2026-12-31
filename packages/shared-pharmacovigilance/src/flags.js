// Integration switches. They live in feature_flags (Admin, Platform health) and default to OFF: an unread or unknown flag
// is a disabled one. A flag alone never activates an integration: credentials and approval are checked on the server too.
export const PV_FLAGS = {
  NAFDAC_EXTERNAL_HANDOFF_ENABLED: 'nafdac_external_handoff_enabled',
  VIGIMOBILE_INTEGRATION_ENABLED: 'vigimobile_integration_enabled',
  VIGIFLOW_INTEGRATION_ENABLED: 'vigiflow_integration_enabled',
  E2B_R3_VALIDATED_EXPORT_ENABLED: 'e2b_r3_validated_export_enabled',
  VIGIACCESS_API_ENABLED: 'vigiaccess_api_enabled',
  MEDDRA_TERMINOLOGY_ENABLED: 'meddra_terminology_enabled',
  WHODRUG_TERMINOLOGY_ENABLED: 'whodrug_terminology_enabled',
  NAFDAC_AUTOMATED_SUBMISSION_ENABLED: 'nafdac_automated_submission_enabled',
}

export function readPvFlags(raw) {
  const out = {}
  for (const key of Object.values(PV_FLAGS)) out[key] = raw?.[key] === true
  return out
}
