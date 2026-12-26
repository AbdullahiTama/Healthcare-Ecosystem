// Admin console › Affiliates › Terms & Conditions: publish a new version, see who has signed, and open signed agreements.
// Published versions and signatures are append-only in the database (carehub_20270417).
import { useEffect, useState } from 'react'
import { Card, Empty, ErrorState, GhostBtn, Input, Loading, Pill, StatCard, TealBtn, Textarea } from '../../../components/ui/index'
import { theme } from '../../../styles/theme'
import { affiliateRepository } from '../repositories'
import { formatDate, formatRate, readableError } from '../services/affiliate'
import { RATE_PLACEHOLDER, previewTerms } from '../services/agreement'
import { AgreementPreview, SignedList, Terms } from '../Agreement'
import ActionDialog from './ActionDialog'
import { useLoad, run } from './panel'

const { navy, gray500, gray600, border } = theme

export default function TermsAdmin({ notify }) {
  const { data, error, loading, reload } = useLoad(() => affiliateRepository.terms(), [])
  const [draft, setDraft] = useState(null)
  const [dialog, setDialog] = useState(null)
  const current = data?.versions?.[0]
  useEffect(() => { if (current) setDraft({ title: current.title, body: current.body }) }, [current])

  if (loading && !data) return <Loading text="Loading the terms…" />
  if (error) return <ErrorState message={error} onRetry={reload} />
  if (!current || !draft) return <Empty title="No terms published" />
  const changed = draft.title.trim() !== current.title || draft.body.trim() !== current.body
  const hasRate = draft.body.includes(RATE_PLACEHOLDER)

  const publish = () => setDialog({
    title: `Publish version ${current.version + 1}`, confirmLabel: 'Publish',
    intro: 'Affiliates see the new version at once, and every active affiliate is emailed your summary of what changed. A published version cannot be edited or removed, and agreements already signed keep the text they were signed with.',
    fields: [
      { name: 'summary', label: 'What changed (affiliates see this)', type: 'textarea', required: true, minLength: 3 },
      { name: 'accept', label: 'Must affiliates sign again?', type: 'select', required: true,
        options: [{ value: 'yes', label: 'Yes, ask every affiliate to accept and sign' }, { value: 'no', label: 'No, only show that the terms were updated' }] },
    ],
    onSubmit: run((v) => affiliateRepository.publishTerms({ basedOn: current.version, title: draft.title, body: draft.body, requiresAcceptance: v.accept === 'yes', changeSummary: v.summary }), notify, 'Terms published', reload),
  })

  return (
    <div style={{ display: 'grid', gap: 14 }}>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 12 }}>
        <StatCard label="Current version" value={current.version} sub={`Published ${formatDate(current.published_at)}`} />
        <StatCard label="Active affiliates" value={data.active_affiliates} />
        <StatCard label="Awaiting signature" value={data.awaiting_signature} />
      </div>
      <Card style={{ padding: 18, display: 'grid', gap: 12 }}>
        <h2 style={{ margin: 0, fontSize: 16, color: navy }}>Edit the terms</h2>
        <p style={{ margin: 0, fontSize: 13, color: gray600 }}>
          Write <code>{RATE_PLACEHOLDER}</code> where the commission percentage belongs. Each affiliate sees their own current rate there, so a rate change in Settings needs no edit here.
          Leave a blank line between paragraphs. A short line that starts with a number, such as &ldquo;1. Commission&rdquo;, becomes a heading.
        </p>
        <Input label="Title" id="terms-title" value={draft.title} onChange={(v) => setDraft((d) => ({ ...d, title: v }))} maxLength={150} />
        <Textarea label="Terms" id="terms-body" rows={18} value={draft.body} onChange={(v) => setDraft((d) => ({ ...d, body: v }))} maxLength={30000}
          error={hasRate ? undefined : `Keep ${RATE_PLACEHOLDER} in the terms.`} />
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <TealBtn disabled={!changed || !hasRate} onClick={publish}>Publish new version</TealBtn>
          <GhostBtn disabled={!changed} onClick={() => setDraft({ title: current.title, body: current.body })}>Discard changes</GhostBtn>
        </div>
        <details>
          <summary style={{ cursor: 'pointer', fontSize: 13, fontWeight: 700, color: navy }}>Preview as an affiliate on the default rate ({formatRate(data.default_rate_percent)})</summary>
          <div style={{ marginTop: 10, fontSize: 14, lineHeight: 1.6, color: gray600, maxWidth: '68ch' }}><Terms text={previewTerms(draft.body, data.default_rate_percent)} /></div>
        </details>
      </Card>
      <Card style={{ padding: 18 }}>
        <h2 style={{ margin: '0 0 8px', fontSize: 16, color: navy }}>Published versions</h2>
        <ul style={{ listStyle: 'none', margin: 0, padding: 0, fontSize: 13 }}>
          {data.versions.map((v) => (
            <li key={v.id} style={{ padding: '10px 0', borderTop: `1px solid ${border}` }}>
              <strong style={{ color: navy }}>Version {v.version}</strong> <Pill label={v.requires_acceptance ? 'Signature required' : 'No signature needed'} type={v.requires_acceptance ? 'blue' : 'gray'} />
              <span style={{ display: 'block', color: gray500, marginTop: 4 }}>{formatDate(v.published_at)}, signed by {v.signatures} affiliate{v.signatures === 1 ? '' : 's'}{v.change_summary ? `. ${v.change_summary}` : ''}</span>
            </li>
          ))}
        </ul>
      </Card>
      <ActionDialog open={!!dialog} {...(dialog || {})} onClose={() => setDialog(null)} />
    </div>
  )
}

// One affiliate's signed agreements, on their admin page.
export function AffiliateAgreements({ affiliateId }) {
  const { data, error, loading, reload } = useLoad(() => affiliateRepository.agreementsOf(affiliateId), [affiliateId])
  const [open, setOpen] = useState(null)
  const [failure, setFailure] = useState('')
  const view = async (id) => {
    setFailure('')
    try { setOpen(await affiliateRepository.agreement(id)) } catch (e) {
      console.warn('[affiliates-admin] agreement load failed', e?.message)
      setFailure(readableError(e))
    }
  }
  return (
    <section>
      <h3 style={{ fontSize: 14, margin: '0 0 6px' }}>Signed agreements</h3>
      {loading ? <Loading text="Loading agreements…" /> : error ? <ErrorState message={error} onRetry={reload} /> : (
        <>
          {data.must_sign && <p style={{ margin: '0 0 6px', fontSize: 13, color: gray600 }}><Pill label="Awaiting signature" type="amber" /> {data.may_refer ? 'The referral link keeps working.' : 'The referral link stays inactive until the agreement is signed.'}</p>}
          {data.signed.length === 0 ? <p style={{ fontSize: 13, color: gray500, margin: 0 }}>Nothing signed yet.</p> : <SignedList signed={data.signed} onOpen={view} />}
          {failure && <div role="alert" style={{ color: theme.danger, fontSize: 13 }}>{failure}</div>}
        </>
      )}
      <AgreementPreview agreement={open} onClose={() => setOpen(null)} />
    </section>
  )
}
