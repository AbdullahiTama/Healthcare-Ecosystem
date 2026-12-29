// VigiAccess: the boundary behind which a real connection would live.
//
// The Uppsala Monitoring Centre (UMC) says an API exists. We hold neither its documentation, nor an agreement, nor a
// price, so there is no request here and no guess at one: `status` answers why, and `search` always refuses. Going live
// takes the UMC's contract, then one provider that implements it, then both locks below. A disabled or half configured
// connection can never answer with figures, real or invented.
export const VIGIACCESS_FLAG = 'vigiaccess_api_enabled'

export function createVigiAccessProvider({ enabled = false, env = process.env } = {}) {
  const state = !enabled ? 'disabled' : !(env.VIGIACCESS_API_BASE_URL && env.VIGIACCESS_API_KEY) ? 'not_configured' : 'contract_unavailable'
  return {
    status: () => ({ state }),
    async search() { throw Object.assign(new Error(`VigiAccess is not available (${state})`), { code: state }) },
  }
}
