import { Home, Search, CalendarCheck, Users, User } from 'lucide-react'

// The five primary destinations, the same as the desktop sidebar (programme doc §7): what a patient comes for first,
// the community second. `match` decides which destination a screen belongs to, so the bar always says where you are.
export const startsWithAny = (path, prefixes) => prefixes.some((p) => path === p || path.startsWith(`${p}/`))
export const PRIMARY_DESTINATIONS = [
  { key: 'home', to: '/', label: 'Home', Icon: Home, match: (p) => p === '/' },
  { key: 'discover', to: '/search', label: 'Discover', Icon: Search,
    match: (p) => startsWithAny(p, ['/search', '/care', '/emergency', '/drug', '/business', '/shop', '/store', '/cart', '/checkout', '/wishlist']) },
  { key: 'appointments', to: '/appointments', label: 'Appointments', Icon: CalendarCheck, match: (p) => startsWithAny(p, ['/appointments']) },
  { key: 'community', to: '/feed', label: 'Community', Icon: Users,
    match: (p) => startsWithAny(p, ['/feed', '/news', '/post', '/live', '/live-show', '/playlist']) },
  { key: 'account', to: '/profile', label: 'Account', Icon: User,
    match: (p) => startsWithAny(p, ['/profile', '/wallet', '/saved', '/notifications', '/orders', '/account', '/earn', '/dashboard']) },
]

// The destination a path belongs to, or undefined for a screen outside the five (no false "you are here").
export const destinationFor = (path) => PRIMARY_DESTINATIONS.find((d) => d.match(path))

// "Find a health service" is current on the search and on the comparison it leads to, not on saved places or referrals.
export function careActive(to, path) {
  if (to === '/care') return path === '/care' || path.startsWith('/care/compare')
  return path === to || path.startsWith(`${to}/`)
}
