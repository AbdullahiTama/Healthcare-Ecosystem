import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

const S = vi.hoisted(() => ({ init: vi.fn(), addEventProcessor: vi.fn(), browserTracingIntegration: () => 'tracing', replayIntegration: () => 'replay' }))
vi.mock('@sentry/react', () => S)
import { initSentry } from './sentry'

describe('initSentry', () => {
  beforeEach(() => { vi.stubEnv('VITE_SENTRY_DSN', 'https://k@example.test/1'); S.init.mockReset(); S.addEventProcessor.mockReset() })
  afterEach(() => { vi.unstubAllEnvs(); window.history.replaceState(null, '', '/') })

  it('keeps no replay of a page opened with a one-time link, and scrubs events and breadcrumbs', () => {
    window.history.replaceState(null, '', '/reset-password?portal=affiliate&token_hash=SECRET&type=recovery')
    initSentry()
    const o = S.init.mock.calls[0][0]
    expect(o.integrations).toEqual(['tracing'])
    const url = { url: window.location.href }
    expect(JSON.stringify([o.beforeBreadcrumb({ data: { ...url } }), S.addEventProcessor.mock.calls[0][0]({ request: { ...url } })])).not.toContain('SECRET')
  })
  it('records replays elsewhere as before', () => { initSentry(); expect(S.init.mock.calls[0][0].integrations).toEqual(['tracing', 'replay']) })
})
