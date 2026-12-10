// The Feed ranking section against a faked admin API, inside the real AdminProvider (confirmation dialog, toasts).
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { renderWithQueryClient as render } from '../../../../test/renderWithQueryClient.jsx'
import { DEFAULT_POOLS, DEFAULT_RANKING_CONFIG } from '../../../social-feed/feedEngine.js'

const api = vi.hoisted(() => ({ callAdminAuth: vi.fn() }))
vi.mock('../../adminApi', async () => ({ ...(await vi.importActual('../../adminApi')), callAdminAuth: api.callAdminAuth }))

import { AdminProvider } from '../../AdminContext.jsx'
import FeedRankingSection from '../FeedRankingSection.jsx'

const ADMIN = { id: 'a1', full_name: 'Feed Editor', role: 'staff' }
const STAMP = '2026-08-13T18:48:27.400729+00:00'
const clone = (v) => JSON.parse(JSON.stringify(v))
const ranking = (over = {}) => ({
  data: {
    weights: clone(DEFAULT_RANKING_CONFIG.weights),
    diversity: clone(DEFAULT_RANKING_CONFIG.diversity),
    pools: { ...clone(DEFAULT_POOLS), trending: { enabled: true, priority: 10, limitCount: 25 } },
    ignored: { weights: ['engagement', 'recency'], diversity: [], pools: [{ pool: 'following', label: 'Following', description: '' }] },
    lastChangedAt: '2026-08-12T00:00:00Z',
    currentVersion: 7,
    history: [
      { id: 7, saved_by: 'a1', saved_by_name: 'Feed Editor', reason: 'Boost new posts', restored_from: null, created_at: '2026-12-07T10:00:00Z' },
      { id: 6, saved_by: null, saved_by_name: null, reason: 'Configuration in effect before the first save from the admin console', restored_from: null, created_at: '2026-12-07T09:00:00Z' },
    ],
    historyUnavailable: false,
    migrationPending: false,
    experiments: [{ key: 'foryou_engine_v1', label: 'For You engine v1', enabled: false, rollout_pct: 0, variant: 'treatment', config: { weights: { recency: 25 }, diversity: { maxPerAuthor: 4 } }, updated_at: STAMP }],
    experimentsUnavailable: false,
    ...over,
  },
})

function routes(map) {
  api.callAdminAuth.mockImplementation(async (action, payload) => {
    const v = map[action]
    if (v === undefined) return { data: [] }
    const out = typeof v === 'function' ? v(payload) : v
    if (out instanceof Error) throw out
    return out
  })
}
const httpError = (status, message, code) => Object.assign(new Error(message), { status, code })
const calls = (action) => api.callAdminAuth.mock.calls.filter(([a]) => a === action).map(([, p]) => p)
const renderSection = () => render(
  <AdminProvider admin={ADMIN} permissions={{ feed_ranking: true }} onSignOut={() => {}}>
    <FeedRankingSection />
  </AdminProvider>,
)
const recency = () => screen.getByRole('spinbutton', { name: 'Weight', description: /Full strength for a new post/ })
const saveBar = () => within(screen.getByRole('region', { name: 'Save feed ranking' }))
const dialog = async (name) => within(await screen.findByRole('dialog', { name }))

beforeEach(() => vi.clearAllMocks())

describe('loading the screen', () => {
  it('shows the values the engine uses, with labels and explanations', async () => {
    routes({ get_feed_ranking: ranking() })
    renderSection()
    expect(await screen.findByText('Recency')).toBeInTheDocument()
    expect(recency()).toHaveValue(10)
    expect(screen.getByText('Content quality (provider authority and medical relevance)')).toBeInTheDocument()
    expect(screen.getByText('Maximum posts per author')).toBeInTheDocument()
    expect(screen.getByRole('spinbutton', { name: 'Priority', description: /Engagement at least 60%/ })).toHaveValue(10)
    expect(saveBar().getByText('No unsaved changes')).toBeInTheDocument()
  })

  it('says which stored values the engine ignores', async () => {
    routes({ get_feed_ranking: ranking() })
    renderSection()
    const notice = await screen.findByText('Stored values the feed does not use')
    expect(notice.parentElement).toHaveTextContent('engagement, recency')
    expect(notice.parentElement).toHaveTextContent('Following')
  })

  it('shows the error and a retry when the load fails', async () => {
    routes({ get_feed_ranking: httpError(500, 'This could not be completed.') })
    renderSection()
    expect(await screen.findByText('This could not be completed.', {}, { timeout: 4000 })).toBeInTheDocument()
  })

  it('is read-only, with an explanation, until the database update is applied', async () => {
    routes({ get_feed_ranking: ranking({ migrationPending: true, currentVersion: null, history: [] }) })
    renderSection()
    expect(await screen.findByText('Changes are switched off until a database update is applied')).toBeInTheDocument()
    expect(recency()).toBeDisabled()
    expect(saveBar().getByRole('button', { name: 'Save changes' })).toBeDisabled()
    expect(screen.getByRole('checkbox', { name: 'Running' })).toBeDisabled()
  })

  it('blocks saving when the history could not be read', async () => {
    routes({ get_feed_ranking: ranking({ historyUnavailable: true, currentVersion: null, history: [] }) })
    renderSection()
    expect(await screen.findByText('The version history could not be loaded.')).toBeInTheDocument()
    expect(recency()).toBeDisabled()
  })
})

describe('editing and saving', () => {
  it('marks a changed field as unsaved with its saved value, and discards', async () => {
    routes({ get_feed_ranking: ranking() })
    renderSection()
    await screen.findByText('Recency')
    fireEvent.change(recency(), { target: { value: '30' } })
    expect(saveBar().getByText('1 unsaved change')).toBeInTheDocument()
    expect(screen.getByText(/Saved value: 10\./)).toBeInTheDocument()
    fireEvent.click(saveBar().getByRole('button', { name: 'Discard changes' }))
    expect(recency()).toHaveValue(10)
    expect(saveBar().getByText('No unsaved changes')).toBeInTheDocument()
  })

  it('refuses an out-of-range value without calling the server', async () => {
    routes({ get_feed_ranking: ranking() })
    renderSection()
    await screen.findByText('Recency')
    fireEvent.change(recency(), { target: { value: '500' } })
    expect(await screen.findByText('Enter a number from 0 to 100.')).toBeInTheDocument()
    fireEvent.click(saveBar().getByRole('button', { name: 'Save changes' }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(calls('save_feed_ranking')).toEqual([])
  })

  it('refuses turning every pool off', async () => {
    routes({ get_feed_ranking: ranking() })
    renderSection()
    await screen.findByText('Recency')
    for (const box of screen.getAllByRole('checkbox', { name: 'On' })) fireEvent.click(box)
    expect(await screen.findByText(/Keep at least one pool on/)).toBeInTheDocument()
  })

  it('confirms with the list of changes and a reason, then saves the whole configuration', async () => {
    let saved = false
    routes({
      get_feed_ranking: () => (saved ? ranking({ currentVersion: 8, weights: { ...clone(DEFAULT_RANKING_CONFIG.weights), freshness: 30 } }) : ranking()),
      save_feed_ranking: () => { saved = true; return { success: true, data: { version_id: 8 } } },
    })
    renderSection()
    await screen.findByText('Recency')
    fireEvent.change(recency(), { target: { value: '30' } })
    fireEvent.click(saveBar().getByRole('button', { name: 'Save changes' }))
    const d = await dialog('Change the For You ranking?')
    expect(d.getByRole('list', { name: 'Changes' })).toHaveTextContent('Recency: 10 → 30')
    expect(d.getByText(/every member/)).toBeInTheDocument()

    fireEvent.click(d.getByRole('button', { name: 'Save changes' }))
    expect(await d.findByText(/Say why/)).toBeInTheDocument()
    expect(calls('save_feed_ranking')).toEqual([])

    fireEvent.change(d.getByLabelText(/Reason/), { target: { value: 'New posts were buried' } })
    fireEvent.click(d.getByRole('button', { name: 'Save changes' }))
    await waitFor(() => expect(calls('save_feed_ranking')).toHaveLength(1))
    const [payload] = calls('save_feed_ranking')
    expect(payload).toMatchObject({ expectedVersion: 7, reason: 'New posts were buried' })
    expect(payload.config.weights.freshness).toBe(30)
    expect(Object.keys(payload.config.pools)).toEqual(Object.keys(DEFAULT_POOLS))
    expect(await screen.findByText(/Feed ranking saved/)).toBeInTheDocument()
    await waitFor(() => expect(saveBar().getByText('No unsaved changes')).toBeInTheDocument())
    expect(recency()).toHaveValue(30)
  })

  it('shows a conflict, keeps nothing half-saved, and loads the latest on request', async () => {
    routes({ get_feed_ranking: ranking(), save_feed_ranking: httpError(409, 'The feed ranking was changed since you opened it.', 'stale') })
    renderSection()
    await screen.findByText('Recency')
    fireEvent.change(recency(), { target: { value: '30' } })
    fireEvent.click(saveBar().getByRole('button', { name: 'Save changes' }))
    const d = await dialog('Change the For You ranking?')
    fireEvent.change(d.getByLabelText(/Reason/), { target: { value: 'New posts were buried' } })
    fireEvent.click(d.getByRole('button', { name: 'Save changes' }))
    expect(await screen.findByText('Someone saved the feed ranking after you opened it.')).toBeInTheDocument()
    expect(screen.queryByText(/Feed ranking saved/)).not.toBeInTheDocument()
    const before = calls('get_feed_ranking').length
    fireEvent.click(screen.getByRole('button', { name: 'Load the latest version' }))
    await waitFor(() => expect(calls('get_feed_ranking').length).toBeGreaterThan(before))
  })

  it('shows the server message when the save fails, and does not claim success', async () => {
    routes({ get_feed_ranking: ranking(), save_feed_ranking: httpError(403, 'Your admin role does not allow this action.') })
    renderSection()
    await screen.findByText('Recency')
    fireEvent.change(recency(), { target: { value: '30' } })
    fireEvent.click(saveBar().getByRole('button', { name: 'Save changes' }))
    const d = await dialog('Change the For You ranking?')
    fireEvent.change(d.getByLabelText(/Reason/), { target: { value: 'New posts were buried' } })
    fireEvent.click(d.getByRole('button', { name: 'Save changes' }))
    expect(await screen.findByText('Your admin role does not allow this action.')).toBeInTheDocument()
    expect(screen.queryByText(/Feed ranking saved/)).not.toBeInTheDocument()
    expect(saveBar().getByText('1 unsaved change')).toBeInTheDocument()
  })
})

describe('history', () => {
  it('lists versions with who and why, and restores one after a reason', async () => {
    routes({ get_feed_ranking: ranking(), restore_feed_ranking: { success: true, data: { version_id: 8 } } })
    renderSection()
    expect(await screen.findByText('Boost new posts')).toBeInTheDocument()
    expect(screen.getByText('In effect')).toBeInTheDocument()
    expect(screen.getByText(/Recorded automatically/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Restore version 7' })).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Restore version 6' }))
    const d = await dialog('Restore version 6?')
    fireEvent.change(d.getByLabelText(/Reason/), { target: { value: 'Undo the boost' } })
    fireEvent.click(d.getByRole('button', { name: 'Restore version' }))
    await waitFor(() => expect(calls('restore_feed_ranking')).toEqual([{ versionId: 6, expectedVersion: 7, reason: 'Undo the boost' }]))
    expect(await screen.findByText(/Version 6 restored/)).toBeInTheDocument()
  })
})

describe('experiments', () => {
  it('shows control and treatment, and flags overrides the engine ignores', async () => {
    routes({ get_feed_ranking: ranking() })
    renderSection()
    expect(await screen.findByText('For You engine v1')).toBeInTheDocument()
    expect(screen.getByText(/the saved ranking with diversity.maxPerAuthor = 4/)).toBeInTheDocument()
    expect(screen.getByText('Some overrides have no effect').parentElement).toHaveTextContent('weights.recency')
  })

  it('asks for confirmation before starting an experiment, and sends only switch and rollout', async () => {
    routes({ get_feed_ranking: ranking(), update_distribution_experiment: { success: true, data: {} } })
    renderSection()
    await screen.findByText('For You engine v1')
    fireEvent.click(screen.getByRole('checkbox', { name: 'Running' }))
    fireEvent.change(screen.getByLabelText('Readers in treatment (%)'), { target: { value: '20' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save experiment' }))
    const confirm = await dialog('Start this experiment?')
    expect(confirm.getByText(/20% of readers/)).toBeInTheDocument()
    expect(calls('update_distribution_experiment')).toEqual([])
    fireEvent.click(confirm.getByRole('button', { name: 'Start experiment' }))
    await waitFor(() => expect(calls('update_distribution_experiment')).toEqual([{ key: 'foryou_engine_v1', enabled: true, rolloutPct: 20, expectedUpdatedAt: STAMP }]))
  })

  it('does not start the experiment when the confirmation is cancelled', async () => {
    routes({ get_feed_ranking: ranking() })
    renderSection()
    await screen.findByText('For You engine v1')
    fireEvent.click(screen.getByRole('checkbox', { name: 'Running' }))
    fireEvent.change(screen.getByLabelText('Readers in treatment (%)'), { target: { value: '20' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save experiment' }))
    fireEvent.click((await dialog('Start this experiment?')).getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(calls('update_distribution_experiment')).toEqual([])
  })

  it('shows results by group, and a stats failure instead of empty numbers', async () => {
    routes({
      get_feed_ranking: ranking(),
      get_distribution_experiment_stats: { data: [
        { variant: 'control', event_type: 'feed_view', event_count: 90, distinct_users: 30 },
        { variant: 'control', event_type: 'engage', event_count: 60, distinct_users: 20 },
        { variant: 'treatment', event_type: 'feed_view', event_count: 10, distinct_users: 4 },
        { variant: 'treatment', event_type: 'engage', event_count: 10, distinct_users: 3 },
      ] },
    })
    renderSection()
    await screen.findByText('For You engine v1')
    fireEvent.click(screen.getByRole('button', { name: 'Show results' }))
    const table = await screen.findByRole('table')
    expect(within(table).getByRole('row', { name: /Control/ })).toHaveTextContent('2.00')
    expect(within(table).getByRole('row', { name: /Treatment/ })).toHaveTextContent('2.50')
  })

  it('surfaces a stats failure', async () => {
    routes({ get_feed_ranking: ranking(), get_distribution_experiment_stats: httpError(403, 'Your admin role does not allow viewing feed experiments.') })
    renderSection()
    await screen.findByText('For You engine v1')
    fireEvent.click(screen.getByRole('button', { name: 'Show results' }))
    expect(await screen.findByText(/Results could not be loaded\. Your admin role does not allow/)).toBeInTheDocument()
  })

  it('warns when more than one experiment is live', async () => {
    const live = (key) => ({ key, label: key, enabled: true, rollout_pct: 10, variant: 'treatment', config: {}, updated_at: STAMP })
    routes({ get_feed_ranking: ranking({ experiments: [live('a'), live('b')] }) })
    renderSection()
    expect(await screen.findByText('More than one experiment is live')).toBeInTheDocument()
  })

  it('says when experiments could not be loaded', async () => {
    routes({ get_feed_ranking: ranking({ experiments: null, experimentsUnavailable: true }) })
    renderSection()
    expect(await screen.findByText('Experiments could not be loaded.')).toBeInTheDocument()
  })
})

describe('Feed ranking: incomplete answer', () => {
  beforeEach(() => vi.clearAllMocks())

  it('says the ranking could not be read instead of showing a blank page or guessed values', async () => {
    routes({ get_feed_ranking: {} })
    renderSection()
    expect(await screen.findByText('The feed ranking could not be read')).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Save feed ranking' })).toBeNull()
  })
})
