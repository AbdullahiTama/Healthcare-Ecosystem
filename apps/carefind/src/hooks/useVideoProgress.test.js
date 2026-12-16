// Part F: updateProgress runs on every timeupdate. Unchanged progress must not re-render or write to storage.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { renderHook, act } from '@testing-library/react'
import { useVideoProgress } from './useVideoProgress.js'

beforeEach(() => { localStorage.clear(); vi.restoreAllMocks() })

describe('useVideoProgress', () => {
  it('stores progress once per percentage point', () => {
    const setItem = vi.spyOn(Storage.prototype, 'setItem')
    const { result } = renderHook(() => useVideoProgress('u1'))
    act(() => result.current.updateProgress('v1', 20, 100))
    const state = result.current.progress
    const writes = setItem.mock.calls.length
    act(() => result.current.updateProgress('v1', 20.2, 100))
    act(() => result.current.updateProgress('v1', 20.4, 100))
    // The same state object (React skips the update) and no storage write.
    expect(result.current.progress).toBe(state)
    expect(setItem.mock.calls.length).toBe(writes)
    act(() => result.current.updateProgress('v1', 21, 100))
    expect(result.current.progress.v1.percent).toBe(21)
  })
})
