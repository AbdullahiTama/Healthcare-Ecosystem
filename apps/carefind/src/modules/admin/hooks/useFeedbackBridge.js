// The feedback signatures the older tabs were written against — showToast(message, { type }) and
// askConfirm({ title, consequence, confirmLabel, action }) — backed by the shared admin toast and confirmation dialog.
// Tabs that already work with these keep working unchanged.
import { useCallback } from 'react'
import { useAdmin } from '../AdminContext.jsx'

export function useFeedbackBridge() {
  const { notify, confirm } = useAdmin()
  const showToast = useCallback((message, options = {}) => notify(message, typeof options === 'object' ? options.type || 'info' : 'info'), [notify])
  const askConfirm = useCallback(async ({ action, ...dialog }) => {
    if (await confirm(dialog)) await action?.()
  }, [confirm])
  return { showToast, askConfirm }
}
