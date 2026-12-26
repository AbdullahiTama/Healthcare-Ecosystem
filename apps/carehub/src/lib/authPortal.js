// Sign-in pages other than the business /login. A password-reset or setup link carries ?portal=<key> so the person
// comes back to the page they sign in on. Only these keys are honoured: the value never becomes a free-form path.
export const AUTH_PORTALS = {
  // opens on "Sign in": the page otherwise opens on "Join", which would send another link
  affiliate: '/affiliate?mode=signin',
  'support-desk': '/support-desk',
}

export function portalKey(searchParams) {
  const key = searchParams?.get?.('portal')
  return key && Object.prototype.hasOwnProperty.call(AUTH_PORTALS, key) ? key : null
}

export function signInPathFor(searchParams) {
  const key = portalKey(searchParams)
  return key ? AUTH_PORTALS[key] : '/login'
}
