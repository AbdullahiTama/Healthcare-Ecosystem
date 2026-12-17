// Decides which chat bubble, if any, a page shows. Mounted once in App, next to the routes.
//
//   /dashboard/*       none here: the business dashboard mounts its own bubble with the business attached
//   /affiliate/*       none here: the affiliate portal mounts its own (signed in or not)
//   /receipt/*         none: printable receipts
//   /admin             the agent console bubble (AgentLauncher) for platform admins
//   /support-desk      the agent console bubble for support staff (it renders nothing for anyone else)
//   /agent/*           the customer bubble for a signed-in referral agent
//   everything else    the customer bubble when a business user is signed in, otherwise the visitor bubble
import { useLocation } from 'react-router-dom'
import { useAuth } from '../../providers/AuthProvider'
import SupportLauncher from './SupportLauncher'
import AgentLauncher from './AgentLauncher'

export function chatModeFor(pathname, { auth, agent } = {}) {
  if (/^\/(dashboard|affiliate|receipt)(\/|$)/.test(pathname)) return null
  if (/^\/admin(\/|$)/.test(pathname)) return auth?.isAdmin ? 'agent' : null
  if (/^\/support-desk(\/|$)/.test(pathname)) return 'agent'
  if (/^\/agent(\/|$)/.test(pathname) && !/^\/agent\/login/.test(pathname)) return agent ? 'customer' : 'guest'
  if (auth && !auth.isAdmin) return 'customer'
  return 'guest'
}

export default function SupportChatMount() {
  const { pathname } = useLocation()
  const { auth, agent } = useAuth() || {}
  const mode = chatModeFor(pathname, { auth, agent })
  if (mode === 'agent') return <AgentLauncher />
  if (mode === 'customer') return <SupportLauncher mode='customer' businessId={auth?.brand?.id || null} />
  if (mode === 'guest') return <SupportLauncher mode='guest' />
  return null
}
