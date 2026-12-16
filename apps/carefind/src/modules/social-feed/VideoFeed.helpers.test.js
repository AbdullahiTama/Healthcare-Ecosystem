// Part F (docs/architecture/CareFind-Video-Playback.md): how much each slide of the video feed preloads, and when a
// progress tick is worth re-rendering the feed.
import { describe, it, expect } from 'vitest'
import { slidePreload, progressChanged } from './VideoFeed.jsx'

describe('slidePreload', () => {
  it('loads the visible clip fully, its neighbours their first frame, and nothing further away', () => {
    expect(slidePreload(3, 3)).toBe('auto')
    expect(slidePreload(2, 3)).toBe('metadata')
    expect(slidePreload(4, 3)).toBe('metadata')
    expect(slidePreload(5, 3)).toBe('none')
    expect(slidePreload(0, 3)).toBe('none')
  })
})

describe('progressChanged', () => {
  it('re-renders for a new clip or a whole percentage point, not for every tick', () => {
    expect(progressChanged(undefined, 0.2)).toBe(true)
    expect(progressChanged({ percent: 10.1 }, 10.9)).toBe(false)
    expect(progressChanged({ percent: 10.9 }, 11.0)).toBe(true)
  })
})
