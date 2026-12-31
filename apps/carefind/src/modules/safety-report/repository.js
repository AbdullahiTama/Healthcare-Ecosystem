import { supabase as defaultClient } from '../../config/supabaseClient'
import { readPvFlags } from '@care-ecosystem/shared-pharmacovigilance'
import { isMissingColumn, isMissingFunction } from '../../lib/dbErrors'
import { blankToNull, medRowFromDraft, productRowFromDraft, reactionRowFromDraft, reportRowFromDraft, withoutNewColumns } from './rows.js'

// ── Safety-report repository (CareFind public channel, Phase 2) ────────────
// Reads/writes ONLY the confidential ADR tables + adr-private storage.
// Never touches posts, feed, reviews or any public surface. The server
// (RLS + submit_adr_public_report) re-validates everything; this module maps
// the wizard draft shape onto row columns and nothing more.

const unwrapSingle = (data) => (Array.isArray(data) ? data[0] : data) || null

export function createSafetyReportRepository(client = defaultClient) {
  const mustAuth = async () => {
    const { data } = await client.auth.getUser()
    const user = data?.user
    if (!user) throw new Error('Sign in to report a side effect.')
    return user
  }

  // Asked once. A failure that is not "no such column" is not an answer: it is thrown, and asked again next time.
  let extended = null
  async function supportsNafdacFields() {
    if (extended !== null) return extended
    const { error } = await client.from('adr_reports').select('patient_age_unit').limit(1)
    if (error && !isMissingColumn(error)) throw error
    extended = !error
    return extended
  }
  const columns = async (kind, row) => ((await supportsNafdacFields()) ? row : withoutNewColumns(kind, row))

  return {
    supportsNafdacFields,

    async getMyProfile() {
      const user = await mustAuth()
      const { data, error } = await client.from('profiles').select('display_name').eq('id', user.id).single()
      if (error) return { display_name: '' }
      return data || { display_name: '' }
    },

    async createDraft(initial = {}) {
      const user = await mustAuth()
      const { data, error } = await client
        .from('adr_reports')
        .insert({ ...(await columns('report', reportRowFromDraft(initial))), report_source: 'public', module_type: 'public', status: 'draft', business_id: null, reporter_auth_user_id: user.id, origin_channel_detail: 'carefind-web' })
        .select()
        .single()
      if (error) throw error
      return data
    },

    async getMyDrafts() {
      const user = await mustAuth()
      const { data, error } = await client
        .from('adr_reports')
        .select('report_id, report_number, status, updated_at, created_at')
        .eq('reporter_auth_user_id', user.id)
        .eq('report_source', 'public')
        .eq('status', 'draft')
        .order('updated_at', { ascending: false })
      if (error) throw error
      return data || []
    },

    async getDraftWithDetails(reportId) {
      const [report, products, meds, reactions, photos, routes] = await Promise.all([
        client.from('adr_reports').select('*').eq('report_id', reportId).single(),
        client.from('adr_report_products').select('*').eq('report_id', reportId).order('created_at'),
        client.from('adr_report_concomitant_meds').select('*').eq('report_id', reportId).order('created_at'),
        client.from('adr_report_reactions').select('*').eq('report_id', reportId).order('created_at'),
        client.from('adr_report_evidence_photos').select('*').eq('report_id', reportId).order('created_at'),
        client.from('adr_product_company_routes').select('*').eq('report_id', reportId).order('created_at'),
      ])
      for (const r of [report, products, meds, reactions, photos, routes]) {
        if (r.error) throw r.error
      }
      if (!report.data) return null
      return { ...report.data, products: products.data || [], meds: meds.data || [], reactions: reactions.data || [], photos: photos.data || [], routes: routes.data || [] }
    },

    async updateDraft(reportId, draft) {
      const { data, error } = await client
        .from('adr_reports')
        .update(await columns('report', reportRowFromDraft(draft)))
        .eq('report_id', reportId)
        .select()
        .single()
      if (error) throw error
      return data
    },

    async deleteDraft(reportId) {
      const { error } = await client.from('adr_reports').delete().eq('report_id', reportId)
      if (error) throw error
    },

    async saveProduct(reportId, product) {
      const row = { ...(await columns('product', productRowFromDraft(product))), report_id: reportId }
      if (product.product_id) {
        const { data, error } = await client.from('adr_report_products').update(row).eq('product_id', product.product_id).eq('report_id', reportId).select().single()
        if (error) throw error
        return data
      }
      const { data, error } = await client.from('adr_report_products').insert(row).select().single()
      if (error) throw error
      return data
    },

    async deleteProduct(productId, reportId) {
      const { error } = await client.from('adr_report_products').delete().eq('product_id', productId).eq('report_id', reportId)
      if (error) throw error
    },

    async saveReaction(reportId, reaction) {
      const row = { ...(await columns('reaction', reactionRowFromDraft(reaction))), report_id: reportId }
      if (reaction.reaction_id) {
        const { data, error } = await client.from('adr_report_reactions').update(row).eq('reaction_id', reaction.reaction_id).eq('report_id', reportId).select().single()
        if (error) throw error
        return data
      }
      const { data, error } = await client.from('adr_report_reactions').insert(row).select().single()
      if (error) throw error
      return data
    },

    async deleteReaction(reactionId, reportId) {
      const { error } = await client.from('adr_report_reactions').delete().eq('reaction_id', reactionId).eq('report_id', reportId)
      if (error) throw error
    },

    async saveMed(reportId, med) {
      const row = { ...(await columns('med', medRowFromDraft(med))), report_id: reportId }
      if (med.med_id) {
        const { data, error } = await client.from('adr_report_concomitant_meds').update(row).eq('med_id', med.med_id).eq('report_id', reportId).select().single()
        if (error) throw error
        return data
      }
      const { data, error } = await client.from('adr_report_concomitant_meds').insert(row).select().single()
      if (error) throw error
      return data
    },

    async deleteMed(medId, reportId) {
      const { error } = await client.from('adr_report_concomitant_meds').delete().eq('med_id', medId).eq('report_id', reportId)
      if (error) throw error
    },

    async uploadAttachment(reportId, file, caption = '') {
      const user = await mustAuth()
      const ext = (file.name && file.name.split('.').pop()) || 'jpg'
      const path = `${user.id}/${reportId}/${Date.now()}-${Math.random().toString(36).slice(2)}.${ext}`
      const { error: uploadError } = await client.storage.from('adr-private').upload(path, file, { contentType: file.type || 'image/jpeg' })
      if (uploadError) throw uploadError
      const { data, error } = await client
        .from('adr_report_evidence_photos')
        .insert({ report_id: reportId, evidence_photo_file: path, evidence_photo_type: 'other', evidence_photo_caption: caption || null })
        .select()
        .single()
      if (error) throw error
      return data
    },

    async removeAttachment(photoId, reportId, path) {
      const { error } = await client.from('adr_report_evidence_photos').delete().eq('photo_id', photoId).eq('report_id', reportId)
      if (error) throw error
      if (path) await client.storage.from('adr-private').remove([path])
    },

    async signedAttachmentUrl(path, expiresIn = 3600) {
      const { data, error } = await client.storage.from('adr-private').createSignedUrl(path, expiresIn)
      if (error) throw error
      return data?.signedUrl || null
    },

    async searchCompanies(query, limit = 20) {
      const { data, error } = await client.rpc('search_eligible_product_companies', { p_query: query || null, p_limit: limit })
      if (error) throw error
      return data || []
    },

    async createRoute({ reportId, productId, kind, businessId = null, candidateName = null, idempotencyKey = null }) {
      const { data, error } = await client.rpc('create_adr_product_route', {
        p_report_id: reportId,
        p_product_id: productId,
        p_selection_kind: kind,
        p_responsible_business_id: businessId,
        p_candidate_name: candidateName,
        p_idempotency_key: idempotencyKey,
      })
      if (error) throw error
      return unwrapSingle(data)
    },

    // The optional contact for a company entered by hand (carehub_20270422), read by CareHub reviewers only.
    // Before that migration is applied the contact is not kept: logged, and the draft saves as before.
    async setCandidateContact(routeId, email) {
      const { data, error } = await client.rpc('set_adr_route_candidate_contact', { p_route_id: routeId, p_email: email || null })
      if (error) {
        if (/could not find the function|does not exist|PGRST202|42883/i.test(`${error.code || ''} ${error.message || ''}`)) {
          console.warn('[safety-report] company contact not kept: set_adr_route_candidate_contact is not available')
          return null
        }
        throw error
      }
      return unwrapSingle(data)
    },

    async submit(reportId) {
      const { data, error } = await client.rpc('submit_adr_public_report', { p_report_id: reportId })
      if (error) throw error
      return unwrapSingle(data)
    },

    // Status lookup by ADR number (track_adr_report). Returns stage names only.
    // `contact` (the e-mail or phone the report was made with) is needed only when
    // the caller is not the signed-in reporter. Resolves to { found:false } for any
    // mismatch; rejects for sign-in, rate-limit and network problems.
    async trackReport(reportNumber, contact = null) {
      const { data, error } = await client.rpc('track_adr_report', {
        p_report_number: reportNumber,
        p_contact: blankToNull(contact),
      })
      if (error) throw error
      return data
    },

    // ── NAFDAC handoff and follow-ups (carehub_20270451, carehub_20270452) ──

    // The signed-in reporter's own submitted report, by its number; null for anyone else's.
    async getOwnReportId(reportNumber) {
      const user = await mustAuth()
      const { data, error } = await client.from('adr_reports').select('report_id, status')
        .eq('report_number', reportNumber).eq('reporter_auth_user_id', user.id).maybeSingle()
      if (error) throw error
      return data && data.status !== 'draft' ? data.report_id : null
    },

    // { enabled, submissions }. submissions is null while the record is not deployed: the channels still work.
    async getRegulatoryState(reportId) {
      const [flags, status] = await Promise.all([client.rpc('get_pv_feature_flags'), client.rpc('get_adr_regulatory_status', { p_report_ids: [reportId] })])
      if (isMissingFunction(flags.error) || isMissingFunction(status.error)) return { enabled: true, submissions: null }
      if (flags.error || status.error) throw flags.error || status.error
      return { enabled: readPvFlags(flags.data).nafdac_external_handoff_enabled, submissions: status.data || [] }
    },

    async openHandoff(reportId, destination) {
      const { data, error } = await client.rpc('open_adr_regulatory_handoff', { p_report_id: reportId, p_destination: destination })
      if (error) throw error
      return data
    },

    async confirmRegulatorySubmission(submissionId, reference) {
      const { data, error } = await client.rpc('confirm_adr_regulatory_submission', { p_submission_id: submissionId, p_reference: blankToNull(reference) })
      if (error) throw error
      return data
    },

    // A new draft version of the same case. null while follow-ups are not deployed.
    async startFollowUp(reportId, kind, reason) {
      const { data, error } = await client.rpc('start_adr_follow_up', { p_report_id: reportId, p_kind: kind, p_reason: blankToNull(reason) })
      if (isMissingFunction(error)) return null
      if (error) throw error
      return data
    },
  }
}

export const safetyReportRepository = createSafetyReportRepository()
