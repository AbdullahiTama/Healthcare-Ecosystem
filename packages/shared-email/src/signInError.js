// Why a password sign-in failed, for the sign-in pages of both apps.
//
// Supabase Auth returns an error both when it refuses the password and when it could not check it (its database timed out,
// the network dropped, too many tries). Showing "Incorrect email or password" for the second kind sent people to reset a
// password that was right (the outage of 2026-12-27, CODE_AUDIT A174). It says nothing about whether an account exists.
//
// Browser-safe: no Node or Supabase imports.

export const SIGN_IN_UNAVAILABLE_MESSAGE = 'We could not reach the server to sign you in. This does not mean your password is wrong. Check your connection, or try again in a few minutes.'
export const SIGN_IN_RATE_LIMITED_MESSAGE = 'Too many attempts. Wait a minute and try again.'

/** The server never answered the question: offline, timed out, or failing (status 0 or 5xx). */
export function isAuthUnavailable(error) {
  if (!error) return false
  if (error.name === 'AuthRetryableFetchError' || error.status === 0 || error.status >= 500) return true
  // the account lookup after sign-in goes through sbFetch / fetch, whose errors carry the status only in the text
  return /^Supabase error \(5\d\d\)|^(TypeError: )?(Failed to fetch|Load failed|NetworkError)/i.test(String(error.message || ''))
}

/** The message for a sign-in that failed for a reason other than the credentials, or '' when the credentials were refused. */
export function signInOutageMessage(error) {
  if (isAuthUnavailable(error)) return SIGN_IN_UNAVAILABLE_MESSAGE
  if (error?.status === 429) return SIGN_IN_RATE_LIMITED_MESSAGE
  return ''
}
