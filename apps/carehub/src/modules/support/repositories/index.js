// Customer support (carehub_20270403). Every call is a database function: customers and support staff never read or
// write the support tables directly, and the database decides who may see a conversation, an internal note or an
// e-mail address.

import { sbFetch, sbUpload, sbSignUrl } from '../../../services/supabase'
import { fetchWithSession } from '../../../lib/sessionFetch'
import { SUPPORT_FILES_BUCKET, newFilePath, uploadFiles, cachedLink } from '../services/attachments'

const rpc = (request, name, args = {}) => request(`rpc/${name}`, { method: 'POST', body: JSON.stringify(args) })

// Files (carehub_20270406) are uploaded straight to the private bucket with the person's own session; the storage
// policy only accepts a path inside a conversation they may write to. The reply then attaches them. Without files
// the original function signatures are used, so replies keep working on a database without carehub_20270406.
export function createSupportRepository({ request = sbFetch, sessionFetch = fetchWithSession, upload = sbUpload, signUrl = sbSignUrl } = {}) {
  const uploadAll = (ticketId, files) => uploadFiles(files, async (file) => {
    const path = newFilePath(ticketId, file.type)
    await upload(SUPPORT_FILES_BUCKET, path, file, file.type, 'Could not upload the file')
    return path
  })
  return {
    // customers (business owners and staff, affiliates, any signed-in user)
    publicInfo: () => rpc(request, 'support_public_info'),
    create: ({ businessId = null, category, subject, message }) =>
      rpc(request, 'support_create_conversation', { p_business_id: businessId, p_category: category, p_subject: subject, p_message: message }),
    myConversations: (businessId = null) => rpc(request, 'support_my_conversations', { p_business_id: businessId }),
    conversation: (ticketId) => rpc(request, 'support_conversation', { p_ticket_id: ticketId }),
    reply: async (ticketId, message, files = []) => {
      if (!files.length) return rpc(request, 'support_customer_reply', { p_ticket_id: ticketId, p_message: message })
      const list = await uploadAll(ticketId, files)
      return rpc(request, 'support_customer_reply', { p_ticket_id: ticketId, p_message: message || '', p_files: list })
    },
    // A short-lived link to an attachment; the storage policy decides who may open it.
    fileUrl: (attachment) => cachedLink(attachment.path, () => signUrl(SUPPORT_FILES_BUCKET, attachment.path, 300)),

    // support staff
    role: () => rpc(request, 'support_role'),
    // live chat availability (carehub_20270404): admins and agents only; the database refuses anyone else
    heartbeat: (available = true) => rpc(request, 'support_heartbeat', { p_available: available }),
    inbox: ({ view = 'all', status = null, category = null, search = null, limit = 200 } = {}) =>
      rpc(request, 'support_inbox', { p_view: view, p_status: status || null, p_category: category || null, p_search: search || null, p_limit: limit }),
    staffReply: async (ticketId, message, { internal = false, nextStatus = null, files = [] } = {}) => {
      const args = { p_ticket_id: ticketId, p_message: message || '', p_internal: internal, p_next_status: nextStatus || null }
      if (files.length) args.p_files = await uploadAll(ticketId, files)
      return rpc(request, 'support_staff_reply', args)
    },
    // Routing (carehub_20270406): who is online, how many chats are waiting, and the auto-assign settings.
    routingInfo: () => rpc(request, 'support_routing_info'),
    setRouting: (autoAssign, chatsPerAgent) =>
      rpc(request, 'admin_support_set_routing', { p_auto_assign: !!autoAssign, p_chats_per_agent: Number(chatsPerAgent) }),
    assign: (ticketId, assigneeUserId) => rpc(request, 'support_assign', { p_ticket_id: ticketId, p_assignee: assigneeUserId || null }),
    setStatus: (ticketId, status, note) => rpc(request, 'support_set_status', { p_ticket_id: ticketId, p_status: status, p_note: note || null }),
    analytics: (from = null, to = null) => rpc(request, 'support_analytics', { p_from: from, p_to: to }),
    staffList: () => rpc(request, 'admin_support_staff_list'),
    setStaff: (email, role, active, displayName) =>
      rpc(request, 'admin_support_set_staff', { p_email: email, p_role: role, p_active: active, p_display_name: displayName || null }),
    // Adding someone goes through the API: it can create the account and e-mail a setup link, which needs the
    // service role. The database re-checks that the caller is a platform administrator.
    inviteStaff: ({ email, role, displayName }) => sessionFetch('/api/support-staff-invite', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, role, display_name: displayName || null }),
    }).then(async (res) => {
      const data = await res.json().catch(() => ({}))
      if (!res.ok) { const err = new Error(data.error || `Request failed (${res.status})`); err.status = res.status; err.data = data; throw err }
      return data
    }),
    updateSettings: ({ workingHoursText, responseTargetHours, teamEmail }) =>
      rpc(request, 'admin_support_update_settings', { p_working_hours_text: workingHoursText || null, p_response_target_hours: responseTargetHours ?? null, p_team_email: teamEmail || null }),
  }
}

export const supportRepository = createSupportRepository()
