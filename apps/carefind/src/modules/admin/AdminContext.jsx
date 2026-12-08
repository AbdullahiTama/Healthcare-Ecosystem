// What every admin section needs without prop drilling: the verified admin, their permission map, and the two shared
// feedback channels (a toast for outcomes, a confirmation dialog for irreversible actions).
//
// `permissions` comes only from the server's `verify` response for this session. It is never read from or written to
// localStorage: a stored copy could be stale or edited, and although the server re-checks every action, the screen
// should not offer what the server will refuse.
import { createContext, useCallback, useContext, useMemo, useRef, useState } from 'react'
import { ConfirmDialog, Toast, useToast } from '../../components/ui'
import { canAccess, clientCan } from './lib/adminAccess.js'

const AdminContext = createContext(null)

export function AdminProvider({ admin, permissions, onSignOut, children }) {
  const { msg, type, actionLabel, onAction, show } = useToast()
  const [dialog, setDialog] = useState(null)
  const resolverRef = useRef(null)

  const notify = useCallback((message, kind = 'info') => show(message, { type: kind }), [show])

  // confirm({ title, consequence, confirmLabel, danger }) -> Promise<boolean>. `consequence` states what will actually
  // happen (SCREEN_PATTERNS.md pattern 29), never a bare "Are you sure?".
  const confirm = useCallback((options) => new Promise((resolve) => {
    resolverRef.current?.(false)
    resolverRef.current = resolve
    setDialog({ confirmLabel: 'Confirm', danger: true, ...options })
  }), [])

  const settle = useCallback((answer) => {
    const resolve = resolverRef.current
    resolverRef.current = null
    setDialog(null)
    resolve?.(answer)
  }, [])

  const value = useMemo(() => ({
    admin,
    permissions,
    isSuperAdmin: admin?.role === 'super_admin',
    can: (key) => canAccess(permissions, key),
    canDo: (action) => clientCan(action, { role: admin?.role, permissions }),
    notify,
    confirm,
    signOut: onSignOut,
  }), [admin, permissions, notify, confirm, onSignOut])

  return (
    <AdminContext.Provider value={value}>
      {children}
      <ConfirmDialog
        show={Boolean(dialog)}
        onClose={() => settle(false)}
        onConfirm={() => settle(true)}
        title={dialog?.title}
        consequence={dialog?.consequence}
        confirmLabel={dialog?.confirmLabel}
        danger={dialog?.danger}
      />
      <Toast msg={msg} type={type} actionLabel={actionLabel} onAction={onAction} />
    </AdminContext.Provider>
  )
}

export function useAdmin() {
  const ctx = useContext(AdminContext)
  if (!ctx) throw new Error('useAdmin must be used inside <AdminProvider>')
  return ctx
}
