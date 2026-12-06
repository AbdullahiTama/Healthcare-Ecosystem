import { useCallback, useEffect, useRef, useState } from 'react'
import { newsRepository } from './repositories'
import { readerKey } from '../../utils/readerKey.js'
import { TOGGLES, engagementFromArticle, engagementErrorMessage, mergeEngagement, optimisticToggle } from './newsEngagement.js'

const FALLBACK = {
  like: 'Could not update your like. Please try again.',
  bookmark: 'Could not update your saved articles. Please try again.',
  repost: 'Could not update your repost. Please try again.',
}

// A reader's engagement with one story: the counts, their own like/bookmark/repost, and the actions.
//
// The parent owns the story (its counts) and the reader's flags (`mine`); this hook shows a tap at once, asks the
// database, then shows the database's answer and passes it to `onChange` so the parent's copy stays the source of
// truth. When the parent's copy changes and nothing is in flight, the hook starts again from it.
//
// toggle(action) resolves to { ok, on } | { needsSignIn: true } | { error } | { ignored: true } (a tap while the
// same action is still in flight: the first one decides).
export function useNewsEngagement({ article, user, mine, onChange }) {
  const seed = engagementFromArticle(article, mine)
  const seedKey = JSON.stringify(seed)
  const [state, setState] = useState(seed)
  const [pending, setPending] = useState({})
  const inFlight = useRef({})
  const stateRef = useRef(state)
  stateRef.current = state
  const onChangeRef = useRef(onChange)
  onChangeRef.current = onChange
  const newsId = article?.id

  useEffect(() => {
    if (!Object.values(inFlight.current).some(Boolean)) setState(JSON.parse(seedKey))
  }, [seedKey])

  // An answer while another action is in flight must not undo that action's optimistic flag.
  const mergeAnswer = useCallback((answer, own) => {
    const safe = { ...answer }
    for (const [action, busy] of Object.entries(inFlight.current)) {
      if (busy && action !== own) delete safe[TOGGLES[action].flag]
    }
    setState((s) => mergeEngagement(s, safe))
  }, [])

  const toggle = useCallback(async (action) => {
    if (!TOGGLES[action]) return { ignored: true }
    if (!user) return { needsSignIn: true }
    if (inFlight.current[action]) return { ignored: true }
    const on = !stateRef.current[TOGGLES[action].flag]
    inFlight.current[action] = true
    setPending((p) => ({ ...p, [action]: true }))
    setState((s) => optimisticToggle(s, action, on))
    try {
      const answer = await newsRepository.engage(newsId, action, on)
      mergeAnswer(answer, action)
      onChangeRef.current?.(answer)
      return { ok: true, on }
    } catch (err) {
      console.error(`[news] ${action} failed:`, err)
      setState((s) => optimisticToggle(s, action, !on))
      return { error: engagementErrorMessage(err, FALLBACK[action]) }
    } finally {
      inFlight.current[action] = false
      setPending((p) => ({ ...p, [action]: false }))
    }
  }, [newsId, user, mergeAnswer])

  // Counts a share that happened. A failure to count is logged and not shown: the reader's share already worked.
  const recordShare = useCallback(async (channel) => {
    try {
      const answer = await newsRepository.recordShare(newsId, channel, user ? null : readerKey())
      if (answer?.counted) {
        mergeAnswer({ share_count: answer.share_count })
        onChangeRef.current?.({ share_count: answer.share_count })
      }
      return answer
    } catch (err) {
      console.error('[news] could not record the share:', err)
      return null
    }
  }, [newsId, user, mergeAnswer])

  return { state, pending, toggle, recordShare }
}
