import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import VideoPlayer, { playableSrc } from './VideoPlayer'

describe('VideoPlayer', () => {
  it('renders a muted inline video with metadata preload and a loading state', () => {
    const { container } = render(<VideoPlayer src="https://cdn.example.com/clip.mp4" ariaLabel="Dr Ada's video" />)

    const video = container.querySelector('video')
    expect(video).not.toBeNull()
    // No poster: the media fragment makes iOS draw the first frame (Part F).
    expect(video.getAttribute('src')).toBe('https://cdn.example.com/clip.mp4#t=0.001')
    expect(video.muted).toBe(true)
    expect(video.hasAttribute('playsinline')).toBe(true)
    expect(video.preload).toBe('metadata')
    expect(screen.getByRole('status')).toBeInTheDocument()
  })

  it('swaps the loading state for the video once it can play', () => {
    const { container } = render(<VideoPlayer src="clip.mp4" />)

    fireEvent.canPlay(container.querySelector('video'))
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
    expect(container.querySelector('video').controls).toBe(false)
  })

  it('shows an error fallback with a Retry button when the video fails to load', () => {
    const { container } = render(<VideoPlayer src="broken.mp4" />)

    fireEvent.error(container.querySelector('video'))
    expect(screen.getByRole('alert')).toBeInTheDocument()
    expect(screen.getByText(/couldn't load/i)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument()
  })

  it('shows a manual play button when autoplay is off and the video is ready', () => {
    const { container } = render(<VideoPlayer src="clip.mp4" autoPlay={false} />)

    fireEvent.canPlay(container.querySelector('video'))
    expect(screen.getByRole('button', { name: 'Play video' })).toBeInTheDocument()
  })

  it('reports the source to the DOM without leaking undefined poster', () => {
    const { container } = render(<VideoPlayer src="clip.mp4" />)
    const video = container.querySelector('video')
    expect(video.hasAttribute('poster')).toBe(false)
  })

  it('renders muted then unmute toggles video.muted and icon', () => {
    const { container } = render(<VideoPlayer src="clip.mp4" />)
    const video = container.querySelector('video')
    expect(video.muted).toBe(true)
    fireEvent.canPlay(video)
    const unmuteBtn = screen.getByRole('button', { name: /unmute/i })
    expect(unmuteBtn).toBeInTheDocument()
    fireEvent.click(unmuteBtn)
    expect(video.muted).toBe(false)
    expect(screen.getByRole('button', { name: /mute video/i })).toBeInTheDocument()
    // toggle back
    fireEvent.click(screen.getByRole('button', { name: /mute video/i }))
    expect(video.muted).toBe(true)
    expect(screen.getByRole('button', { name: /unmute/i })).toBeInTheDocument()
  })

  it('unmute button is available in controls mode', () => {
    const { container } = render(<VideoPlayer src="clip.mp4" controls />)
    fireEvent.canPlay(container.querySelector('video'))
    expect(screen.getByRole('button', { name: /unmute/i })).toBeInTheDocument()
  })

  // Part F (docs/architecture/CareFind-Video-Playback.md)
  it('never carries the autoplay attribute: an off-screen video cannot start by itself', () => {
    const { container } = render(<VideoPlayer src="clip.mp4" />)
    expect(container.querySelector('video').hasAttribute('autoplay')).toBe(false)
  })

  it('is ready from the first frame, before it can play through', () => {
    const { container } = render(<VideoPlayer src="clip.mp4" />)
    fireEvent.loadedData(container.querySelector('video'))
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
  })

  it('shows a buffering indicator while playback waits for data, and clears it when playing resumes', () => {
    const { container } = render(<VideoPlayer src="clip.mp4" />)
    const video = container.querySelector('video')
    fireEvent.canPlay(video)
    fireEvent.waiting(video)
    expect(screen.getByRole('status')).toHaveTextContent('Buffering video')
    expect(video).toHaveAttribute('aria-busy', 'true')
    fireEvent.playing(video)
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
  })

  it('Retry reloads the source and returns to loading', () => {
    const { container } = render(<VideoPlayer src="broken.mp4" />)
    const video = container.querySelector('video')
    const load = vi.spyOn(video, 'load').mockImplementation(() => {})
    fireEvent.error(video)
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(load).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent('Loading video')
  })

  it('starts again from loading when the source changes, never keeping the last clip\'s error', () => {
    const { container, rerender } = render(<VideoPlayer src="a.mp4" />)
    fireEvent.error(container.querySelector('video'))
    expect(screen.getByRole('alert')).toBeInTheDocument()
    rerender(<VideoPlayer src="b.mp4" />)
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(screen.getByRole('status')).toBeInTheDocument()
  })

  it('says a video with no source is not available, without an endless loader or a Retry', () => {
    render(<VideoPlayer src={null} />)
    expect(screen.getByRole('alert')).toHaveTextContent('This video is not available')
    expect(screen.queryByRole('status')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull()
  })

  it('passes the preload the caller chooses', () => {
    const { container } = render(<VideoPlayer src="clip.mp4" preload="none" />)
    expect(container.querySelector('video').preload).toBe('none')
  })

  it('adds the first-frame fragment only without a poster or an existing fragment', () => {
    expect(playableSrc('a.mp4', null)).toBe('a.mp4#t=0.001')
    expect(playableSrc('a.mp4', 'p.jpg')).toBe('a.mp4')
    expect(playableSrc('a.mp4#t=5', null)).toBe('a.mp4#t=5')
    expect(playableSrc('', null)).toBeNull()
  })
})
