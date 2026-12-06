import { describe, it, expect, vi, beforeEach } from 'vitest'
import { screen, fireEvent, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { renderWithQueryClient as render } from '../../test/renderWithQueryClient.jsx'

const repo = vi.hoisted(() => ({ getSavedStories: vi.fn(), engage: vi.fn() }))
vi.mock('./repositories', () => ({ newsRepository: repo }))
vi.mock('../../components/ui', () => ({
  CardSkeleton: () => <div>skeleton</div>,
  Empty: ({ message, action, onAction }) => <div>{message}<button onClick={onAction}>{action}</button></div>,
  ErrorState: ({ message, onRetry }) => <div>{message}<button onClick={onRetry}>Retry</button></div>,
}))
import SavedArticles from './SavedArticles.jsx'

const story = (id, headline) => ({ id, headline, hero_image_url: null, author_id: 'w1', profiles: { full_name: 'Dr Ada' }, news_contributors: [] })
const renderList = () => render(<MemoryRouter><SavedArticles user={{ id: 'u1' }} /></MemoryRouter>)

describe('SavedArticles (Saved page, Articles tab)', () => {
  beforeEach(() => { vi.clearAllMocks(); vi.spyOn(console, 'error').mockImplementation(() => {}) })

  it('loads, then lists the saved stories with links and their writers', async () => {
    repo.getSavedStories.mockResolvedValue([story('n1', 'Measles cases rise'), story('n2', 'Clinic opens')])
    renderList()
    expect(screen.getByText('Loading saved articles')).toBeInTheDocument()
    const link = await screen.findByRole('link', { name: /Measles cases rise/ })
    expect(link).toHaveAttribute('href', '/news/measles-cases-rise-n1')
    expect(link).toHaveTextContent('By Dr Ada')
    expect(screen.getAllByRole('listitem')).toHaveLength(2)
  })

  it('says when there is nothing saved yet', async () => {
    repo.getSavedStories.mockResolvedValue([])
    renderList()
    expect(await screen.findByText('No saved articles yet')).toBeInTheDocument()
  })

  it('offers a retry when the list cannot load', async () => {
    repo.getSavedStories.mockRejectedValueOnce(new Error('down')).mockResolvedValueOnce([story('n1', 'Back')])
    renderList()
    fireEvent.click(await screen.findByRole('button', { name: 'Retry' }))
    expect(await screen.findByRole('link', { name: /Back/ })).toBeInTheDocument()
  })

  it('removes a story through the database and says so; a failure keeps it', async () => {
    repo.getSavedStories.mockResolvedValue([story('n1', 'Measles cases rise'), story('n2', 'Clinic opens')])
    renderList()
    repo.engage.mockRejectedValueOnce(new Error('offline'))
    fireEvent.click(await screen.findByRole('button', { name: 'Remove “Clinic opens” from saved articles' }))
    expect(await screen.findByText('Could not remove it. Please try again.')).toBeInTheDocument()
    expect(screen.getAllByRole('listitem')).toHaveLength(2)
    repo.engage.mockResolvedValueOnce({ bookmarked: false })
    fireEvent.click(screen.getByRole('button', { name: 'Remove “Clinic opens” from saved articles' }))
    expect(await screen.findByText('Removed “Clinic opens” from your saved articles.')).toBeInTheDocument()
    await waitFor(() => expect(screen.getAllByRole('listitem')).toHaveLength(1))
    expect(repo.engage).toHaveBeenLastCalledWith('n2', 'bookmark', false)
  })
})
