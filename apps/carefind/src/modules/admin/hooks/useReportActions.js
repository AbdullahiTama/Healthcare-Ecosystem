// The two outcomes of a report, shared by the Moderation queue and the Reports section so they behave the same:
//
//   keepPost(reportIds)  the content stays; each report is closed as `dismissed` (resolve_report).
//   removePost(postId)   the post is deleted (delete_post); the server closes every pending report about it as
//                        `content_removed`.
//
// Both ask for confirmation and say what will happen. A report that someone else closed in the meantime (409) is
// counted as done rather than shown as a failure; any other failure stops the run and is reported.
import { useCallback } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { useAdmin } from '../AdminContext.jsx'
import { adminKey, useAdminMutation } from './useAdminQuery.js'

const INVALIDATE = ['list_reports', 'list_posts', 'get_dashboard_summary']

export function useReportActions() {
  const { confirm, notify, canDo } = useAdmin()
  const { run, pending } = useAdminMutation()
  const qc = useQueryClient()
  const invalidate = useCallback(() => Promise.all(INVALIDATE.map((a) => qc.invalidateQueries({ queryKey: adminKey(a) }))), [qc])

  const keepPost = useCallback(async (reportIds, { preview } = {}) => {
    const n = reportIds.length
    const ok = await confirm({
      title: n === 1 ? 'Dismiss this report?' : `Dismiss ${n} reports?`,
      consequence: `${preview ? `“${preview.slice(0, 120)}” ` : ''}The content stays up and ${n === 1 ? 'the report is' : 'the reports are'} closed as dismissed. This is recorded in the audit log.`,
      confirmLabel: n === 1 ? 'Dismiss report' : 'Dismiss reports',
      danger: false,
    })
    if (!ok) return false
    let closed = 0
    for (const id of reportIds) {
      let alreadyClosed = false
      const result = await run('resolve_report', { id, outcome: 'dismissed' }, {
        invalidate: [],
        onError: (err) => { alreadyClosed = err.status === 409; return alreadyClosed },
      })
      if (result === null && !alreadyClosed) break // run() has shown the failure; stop rather than half-report success.
      closed += 1
    }
    await invalidate()
    if (closed < n) return false
    notify(n === 1 ? 'Report dismissed. The content stays up.' : `${n} reports dismissed. The content stays up.`, 'success')
    return true
  }, [confirm, notify, run, invalidate])

  const removePost = useCallback(async (postId, { preview, reportCount } = {}) => {
    const ok = await confirm({
      title: 'Remove this post?',
      consequence: `${preview ? `“${preview.slice(0, 120)}” ` : ''}The post is deleted for everyone and cannot be restored.${reportCount ? ` ${reportCount === 1 ? 'Its report is' : `Its ${reportCount} reports are`} closed as content removed.` : ''}`,
      confirmLabel: 'Remove post',
      danger: true,
    })
    if (!ok) return false
    const result = await run('delete_post', { id: postId }, { success: 'Post removed.', invalidate: INVALIDATE })
    return result !== null
  }, [confirm, run])

  return {
    keepPost,
    removePost,
    canKeep: canDo('resolve_report'),
    canRemove: canDo('delete_post'),
    busy: pending === 'resolve_report' || pending === 'delete_post',
  }
}
