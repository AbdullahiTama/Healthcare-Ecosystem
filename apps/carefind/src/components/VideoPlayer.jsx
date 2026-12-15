// A real <video> player for the feed (Phase 5, Feature Group H).
//
// Feed videos autoplay muted, but only while they're actually on screen: an
// IntersectionObserver plays the video once it crosses ~35% of the viewport
// and pauses it when it scrolls out, so a long feed never has every video
// decoding at once (battery + scroll jank). Loading and error states are
// rendered instead of a blank hole, and the element stays accessible: a real
// button affordance when autoplay is off (or the user prefers reduced
// motion), an aria-label, and a visible "couldn't load" fallback instead of
// a silent failure.
//
// Part F (docs/architecture/CareFind-Video-Playback.md): there is no `autoplay` attribute, so an off-screen video never
// starts on its own; the player is "ready" from the first frame, shows a buffering spinner when playback waits for data,
// resets when its source changes, and Retry really reloads. Without a poster the source carries `#t=0.001` so iOS draws
// the first frame instead of a black box.

import { useEffect, useRef, useState } from 'react'
import { Loader2, Play, VideoOff, Volume2, VolumeX } from 'lucide-react'
import { theme } from '../styles/theme'
import { captureMessage } from '../lib/sentry'

// The source the <video> gets: with no poster, a media fragment makes iOS fetch and show the first frame.
export function playableSrc(src, poster) {
  if (!src) return null
  if (poster || src.includes('#')) return src
  return `${src}#t=0.001`
}

function prefersReducedMotion() {
  return typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

function VideoPlayer({
  src,
  poster = null,
  ariaLabel = 'Video',
  controls = false,
  autoPlay = true,
  loop = true,
  muted: initialMuted = true,
  autoUnmute = false,
  onTimeUpdate,
  style,
  objectFit = 'cover',
  fill = true,
  preload = 'metadata',
}) {
  const videoRef = useRef(null)
  // 'loading' until the first frame; 'buffering' while playback waits for data; 'error' when the source failed.
  const [status, setStatus] = useState(src ? 'loading' : 'error')
  const [playing, setPlaying] = useState(false)
  const visibleRef = useRef(false)
  const source = playableSrc(src, poster)

  // A new source starts again from loading: the previous clip's state never carries over.
  useEffect(() => {
    setStatus(src ? 'loading' : 'error')
    setPlaying(false)
  }, [src])
  const [muted, setMuted] = useState(initialMuted)

  // Feed autoplay is a nice-to-have, never a requirement: reduced-motion
  // users get a paused, controllable video instead of an unasked-for one.
  const [wantsAutoplay, setWantsAutoplay] = useState(
    () => autoPlay && !prefersReducedMotion(),
  )

  // Play only while on screen. Play()/pause() run straight from the observer
  // callback rather than through state, so a burst of intersection events
  // can't desync the element from the DOM.
  useEffect(() => {
    const el = videoRef.current
    if (!el || !wantsAutoplay) return

    const io = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          const video = videoRef.current
          if (!video) return
          visibleRef.current = entry.isIntersecting
          if (entry.isIntersecting) video.play().catch(() => {})
          else video.pause()
        })
      },
      { threshold: 0.35 },
    )
    io.observe(el)
    return () => io.disconnect()
  }, [src, wantsAutoplay])

  // Nothing should play while the tab is hidden; resume when it's visible
  // again (the observer alone won't re-fire on tab focus).
  useEffect(() => {
    if (!wantsAutoplay) return
    const onVisibility = () => {
      const video = videoRef.current
      if (!video) return
      if (document.hidden) video.pause()
      else if (visibleRef.current) video.play().catch(() => {})
    }
    document.addEventListener('visibilitychange', onVisibility)
    return () => document.removeEventListener('visibilitychange', onVisibility)
  }, [wantsAutoplay])

  // Keep the DOM element's muted property in sync with state so a user
  // gesture can actually make audio audible (browser autoplay policy requires
  // muted for autoplay, but unmuting via a tap must reach the element).
  useEffect(() => {
    const el = videoRef.current
    if (el) el.muted = muted
  }, [muted])

  // Auto-unmute: when the video becomes active in the VideoFeed, listen for
  // the first user gesture (scroll/tap) and unmute. Browsers require a user
  // gesture before allowing sound — this hooks into that moment so the viewer
  // gets audio without manually tapping the mute button.
  useEffect(() => {
    if (!autoUnmute || !initialMuted) return
    function handleGesture() {
      setMuted(false)
      document.removeEventListener('touchstart', handleGesture)
      document.removeEventListener('click', handleGesture)
    }
    document.addEventListener('touchstart', handleGesture, { once: true })
    document.addEventListener('click', handleGesture, { once: true })
    return () => {
      document.removeEventListener('touchstart', handleGesture)
      document.removeEventListener('click', handleGesture)
    }
  }, [autoUnmute, initialMuted])

  // If the caller changes the initial muted prop, reflect it.
  useEffect(() => {
    setMuted(initialMuted)
  }, [initialMuted])

  // Retry loads the source again (a toggle of play could never recover a failed load), then plays if the player is
  // meant to be playing.
  function retry(e) {
    if (e) { e.preventDefault(); e.stopPropagation() }
    const video = videoRef.current
    if (!video || !src) return
    setStatus('loading')
    video.load()
    if (wantsAutoplay && visibleRef.current) video.play().catch(() => {})
  }

  function handleError(e) {
    setStatus('error')
    const code = e?.currentTarget?.error?.code ?? null
    captureMessage('video failed to load', 'warning', { code, src })
  }

  function togglePlay() {
    const video = videoRef.current
    if (!video) return
    if (video.paused) video.play().catch(() => {})
    else video.pause()
  }

  function toggleMute(e) {
    if (e) {
      e.preventDefault()
      e.stopPropagation()
    }
    setMuted((m) => !m)
  }

  const overlay = {
    position: 'absolute',
    inset: 0,
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    background: 'rgba(0,0,0,0.28)',
    pointerEvents: status === 'error' ? 'auto' : 'none',
    zIndex: 2,
  }

  const playButton = {
    position: 'absolute',
    inset: 0,
    width: '100%',
    height: '100%',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    background: 'rgba(0,0,0,0.35)',
    border: 'none',
    cursor: 'pointer',
    color: '#fff',
    zIndex: 2,
  }

  const videoStyle = fill
    ? { position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit, display: 'block' }
    : { width: '100%', height: 'auto', maxHeight: '100%', maxWidth: '100%', display: 'block', objectFit, background: '#000' }

  return (
    <div
      style={{ position: 'relative', background: '#000', overflow: 'hidden', ...style }}
      onClick={controls ? togglePlay : undefined}
    >
      <video
        ref={videoRef}
        src={source || undefined}
        poster={poster || undefined}
        loop={loop}
        muted={muted}
        playsInline
        controls={controls}
        preload={preload}
        aria-label={ariaLabel}
        aria-busy={status === 'loading' || status === 'buffering'}
        onLoadedData={() => setStatus((s) => (s === 'loading' ? 'ready' : s))}
        onCanPlay={() => setStatus((s) => (s === 'error' ? s : 'ready'))}
        onWaiting={() => setStatus((s) => (s === 'ready' ? 'buffering' : s))}
        onPlaying={() => { setPlaying(true); setStatus('ready') }}
        onPause={() => setPlaying(false)}
        onError={handleError}
        onTimeUpdate={(e) => {
          if (onTimeUpdate && e.target) {
            onTimeUpdate(e.target.currentTime, e.target.duration)
          }
        }}
        style={videoStyle}
      />

      {(status === 'loading' || status === 'buffering') && (
        <div style={{ ...overlay, background: status === 'buffering' ? 'transparent' : overlay.background }} role="status" aria-live="polite">
          <Loader2 size={26} color="#fff" style={{ animation: 'cf-spin 0.7s linear infinite', filter: 'drop-shadow(0 1px 2px rgba(0,0,0,0.6))' }} aria-hidden="true" />
          <span style={{ position: 'absolute', width: 1, height: 1, overflow: 'hidden', clip: 'rect(0 0 0 0)' }}>
            {status === 'buffering' ? 'Buffering video' : 'Loading video'}
          </span>
        </div>
      )}

      {status === 'error' && (
        <div style={overlay} role="alert">
          <VideoOff size={26} color="#fff" aria-hidden="true" />
          <span style={{ color: '#fff', fontSize: 12, fontWeight: 700, textAlign: 'center', padding: '0 16px' }}>
            {src ? "Video couldn't load" : 'This video is not available'}
          </span>
          {src && (
            <button
              type="button"
              onClick={retry}
              style={{ color: '#fff', fontSize: 12, fontWeight: 800, background: 'rgba(255,255,255,0.2)', border: 'none', borderRadius: 999, padding: '0 16px', minHeight: 36, cursor: 'pointer' }}
            >
              Retry
            </button>
          )}
        </div>
      )}

      {/* Manual play affordance when autoplay isn't available or wanted */}
      {!controls && !wantsAutoplay && status === 'ready' && (
        <button
          type="button"
          onClick={togglePlay}
          aria-label={playing ? 'Pause video' : 'Play video'}
          style={playButton}
        >
          {!playing && (
            <span style={{
              width: 52, height: 52, borderRadius: '50%',
              background: 'rgba(0,0,0,0.55)', display: 'flex', alignItems: 'center', justifyContent: 'center',
            }}>
              <Play size={24} fill="#fff" color="#fff" style={{ marginLeft: 3 }} aria-hidden="true" />
            </span>
          )}
        </button>
      )}

      {/* Tap-to-unmute: autoplay is muted for browser policy; user gesture toggles audio */}
      {(status === 'ready' || status === 'buffering') && (
        <button
          type="button"
          onClick={toggleMute}
          aria-label={muted ? 'Unmute video' : 'Mute video'}
          style={{
            position: 'absolute',
            bottom: 10,
            right: 10,
            width: 36,
            height: 36,
            borderRadius: '50%',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            background: 'rgba(0,0,0,0.55)',
            border: 'none',
            cursor: 'pointer',
            color: '#fff',
            zIndex: 3,
          }}
        >
          {muted ? <VolumeX size={18} aria-hidden="true" /> : <Volume2 size={18} aria-hidden="true" />}
        </button>
      )}
    </div>
  )
}

export default VideoPlayer
