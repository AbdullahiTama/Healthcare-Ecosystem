import * as Sentry from '@sentry/react'
import { scrubSecrets, scrubText } from './scrubSecrets'

export function initSentry() {
  const dsn = import.meta.env.VITE_SENTRY_DSN
  if (!dsn) return

  // A replay records the page address itself, past every hook below: none is kept for a page opened with a one-time link.
  const openedWithToken = scrubText(window.location.href) !== window.location.href
  Sentry.init({
    dsn,
    environment: import.meta.env.MODE || 'development',
    integrations: [
      Sentry.browserTracingIntegration(),
      ...(openedWithToken ? [] : [Sentry.replayIntegration({ maskAllText: false, blockAllMedia: false, beforeAddRecordingEvent: (e) => scrubSecrets(e) })]),
    ],
    tracesSampleRate: 0.1,
    replaysSessionSampleRate: 0,
    replaysOnErrorSampleRate: 1.0,
    allowUrls: [/carehub\.ng/i, /vercel\.app/i],
    beforeBreadcrumb: (b) => scrubSecrets(b),
  })
  // Errors and transactions alike: no one-time link or session token leaves in a URL.
  Sentry.addEventProcessor((event) => scrubSecrets(event))
}

export { Sentry }
