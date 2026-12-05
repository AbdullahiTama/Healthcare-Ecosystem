import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { isNewsRepost, newsRepostIds, withNewsStories } from './newsReposts.js'

const repo = vi.hoisted(() => ({ engage: vi.fn() }))
vi.mock('./repositories', () => ({ newsRepository: repo }))
import NewsRepostCard from './NewsRepostCard.jsx'

const story = { id: 'n1', headline: 'Measles cases rise', subtitle: null, hero_image_url: null, author_id: 'w1', profiles: { full_name: 'Dr Ada' } }
const row = { id: 'p1', user_id: 'u2', content: '🔁', post_type: 'news_repost', repost_of_news: 'n1' }

describe('news repost rows', () => {
  it('recognises them by the story reference or the post type, and lists the stories once', () => {
    expect(isNewsRepost(row)).toBe(true)
    expect(isNewsRepost({ post_type: 'news_repost' })).toBe(true)
    expect(isNewsRepost({ repost_of: 'p9', content: '🔁' })).toBe(false)
    expect(newsRepostIds([row, { ...row, id: 'p2' }, { id: 'p3' }])).toEqual(['n1'])
  })

  it('attaches the story to a profile’s news reposts and leaves out those that are not published', async () => {
    const r = {
      getNewsRepostTargets: vi.fn(async () => ({ p2: 'n2' })),
      getStoriesByIds: vi.fn(async () => ({ n1: story })),
    }
    const posts = [{ id: 'a' }, row, { id: 'p2', post_type: 'news_repost', content: '🔁' }]
    const out = await withNewsStories(posts, r)
    expect(out.map((p) => p.id)).toEqual(['a', 'p1'])
    expect(out[1].news_story).toBe(story)
    expect(r.getNewsRepostTargets).toHaveBeenCalledWith(['p2'])
    expect(r.getStoriesByIds).toHaveBeenCalledWith(['n1', 'n2'])
  })

  it('costs nothing when there are no news reposts, and a failed lookup keeps the rest of the profile', async () => {
    const r = { getNewsRepostTargets: vi.fn(), getStoriesByIds: vi.fn(async () => { throw new Error('down') }) }
    expect(await withNewsStories([{ id: 'a' }], r)).toEqual([{ id: 'a' }])
    expect(r.getStoriesByIds).not.toHaveBeenCalled()
    vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(await withNewsStories([{ id: 'a' }, row], r)).toEqual([{ id: 'a' }])
  })
})

describe('NewsRepostCard', () => {
  beforeEach(() => { repo.engage.mockReset() })
  const renderCard = (props) => render(<MemoryRouter><NewsRepostCard post={row} story={story} reposterName="Grace Bello" user={null} {...props} /></MemoryRouter>)

  it('shows a placeholder while the story loads and nothing for an unpublished story', () => {
    const { rerender, container } = renderCard({ story: undefined })
    expect(screen.getByRole('status', { name: 'Loading the story' })).toBeInTheDocument()
    rerender(<MemoryRouter><NewsRepostCard post={row} story={null} reposterName="Grace Bello" /></MemoryRouter>)
    expect(container).toBeEmptyDOMElement()
  })

  it('the reposter can undo it; the card is removed once the database agrees', async () => {
    const onUndone = vi.fn()
    repo.engage.mockResolvedValue({ reposted: false })
    renderCard({ user: { id: 'u2' }, onUndone })
    expect(screen.getByRole('article', { name: 'You reposted a news story' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Undo repost' }))
    await waitFor(() => expect(onUndone).toHaveBeenCalledWith(row))
    expect(repo.engage).toHaveBeenCalledWith('n1', 'repost', false)
  })

  it('a failed undo keeps the card and says so', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const onUndone = vi.fn()
    repo.engage.mockRejectedValue(new Error('offline'))
    renderCard({ user: { id: 'u2' }, onUndone })
    fireEvent.click(screen.getByRole('button', { name: 'Undo repost' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not undo the repost. Please try again.')
    expect(onUndone).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'Undo repost' })).not.toBeDisabled()
  })
})
