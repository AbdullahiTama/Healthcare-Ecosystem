import { describe, expect, it } from 'vitest'
import { actionLabel, targetLabel } from './auditFormat.js'

describe('audit wording', () => {
  it('turns machine action names into a sentence-case label', () => {
    expect(actionLabel('story.update')).toBe('Story update')
    expect(actionLabel('feed_ranking.restore')).toBe('Feed ranking restore')
    expect(actionLabel('')).toBe('Unknown action')
    expect(actionLabel(null)).toBe('Unknown action')
  })

  it('names the target table and a short id', () => {
    expect(targetLabel('admin_users', '3f2a1b9c-0000-4000-8000-000000000000')).toBe('admin users · 3f2a1b9c')
    expect(targetLabel('posts', null)).toBe('posts')
    expect(targetLabel(null, 'abc')).toBe('record · abc')
    expect(targetLabel(null, null)).toBe('')
  })
})
