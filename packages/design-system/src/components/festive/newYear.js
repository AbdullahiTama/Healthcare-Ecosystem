// When the New Year greeting shows, and whether this browser has closed it.
// Kept apart from the component so the date rule can be tested on its own.

const LAST_DAY = 7
const DISMISSED_KEY = 'care_new_year_dismissed'

// The year to greet, or null outside 1–7 January. Uses the device's own
// calendar day, so the greeting starts at the user's midnight, not UTC's.
export function newYearToGreet(date = new Date()) {
  return date.getMonth() === 0 && date.getDate() <= LAST_DAY ? date.getFullYear() : null
}

// Storage can throw (private browsing, blocked cookies). A greeting must never
// break the page it sits on, so a failure just means "not dismissed".
export function isGreetingDismissed(year) {
  try { return localStorage.getItem(DISMISSED_KEY) === String(year) } catch (e) { return false }
}

export function dismissGreeting(year) {
  try { localStorage.setItem(DISMISSED_KEY, String(year)) } catch (e) { /* closes for this visit only */ }
}

// The opening animation plays once per visit (browser session).
const PLAYED_KEY = 'care_new_year_played'

export function hasOpeningPlayed() {
  try { return sessionStorage.getItem(PLAYED_KEY) === '1' } catch (e) { return false }
}

export function markOpeningPlayed() {
  try { sessionStorage.setItem(PLAYED_KEY, '1') } catch (e) { /* plays again next time */ }
}
