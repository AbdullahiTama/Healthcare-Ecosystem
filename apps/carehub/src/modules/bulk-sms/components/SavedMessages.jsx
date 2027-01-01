// Messages kept to be used again (sms_templates). Shown in the composer only once the database has them.
import { useState } from 'react'
import { ConfirmDialog, GhostBtn, Input, Select } from '../../../components/ui'
import { FormDialog } from '../../hr/components/common'
import { hrErrorMessage } from '../../hr/services/hrService'
import { newUuid } from '../../../lib/uuid'
import { Row } from './shared'

export default function SavedMessages({ businessId, repo, initial, body, onUse, showToast }) {
  const [rows, setRows] = useState(initial)
  const [used, setUsed] = useState('')
  const [ask, setAsk] = useState(null) // { use: id } | { remove: id }
  const [name, setName] = useState(null) // null: the save dialog is closed
  const find = (id) => rows.find((t) => t.id === id)
  const apply = (id) => { setUsed(id); onUse(find(id).body) }
  const choose = (id) => { if (!id) setUsed(''); else if (body.trim() && !rows.some((t) => t.body === body.trim())) setAsk({ use: id }); else apply(id) }
  async function remove(id) {
    try { await repo.deleteTemplate(businessId, id); setRows((r) => r.filter((t) => t.id !== id)); setUsed(''); showToast('Saved message deleted') } catch (e) { showToast(hrErrorMessage(e), { type: 'error' }) } finally { setAsk(null) }
  }
  return (
    <>
      <Row style={{ marginBottom: 12 }}>
        {rows.length > 0 && <Select label='Start from a saved message' value={used} onChange={choose} placeholder='Choose one' options={rows.map((t) => ({ value: t.id, label: t.name }))} style={{ flex: '1 1 220px', maxWidth: 360 }} />}
        {used && <GhostBtn onClick={() => setAsk({ remove: used })}>Delete saved message</GhostBtn>}
        {body.trim() && !rows.some((t) => t.body === body.trim()) && <GhostBtn onClick={() => setName('')}>Save this message for later</GhostBtn>}
      </Row>
      <ConfirmDialog show={!!ask?.use} title='Replace what you wrote?' consequence='The saved message takes the place of the text in the box.' confirmLabel='Replace' danger={false} onClose={() => setAsk(null)} onConfirm={() => { apply(ask.use); setAsk(null) }} />
      <ConfirmDialog show={!!ask?.remove} title={`Delete ${find(ask?.remove)?.name || 'this saved message'}?`} consequence='Messages already sent are not changed.' confirmLabel='Delete' danger onClose={() => setAsk(null)} onConfirm={() => remove(ask.remove)} />
      <FormDialog show={name != null} title='Save this message for later' onClose={() => setName(null)} onSubmit={async () => {
        if (name.trim().length < 2) throw new Error('Give it a name.')
        const t = await repo.saveTemplate(businessId, newUuid(), name, body); setRows((r) => [...r, t].sort((a, b) => a.name.localeCompare(b.name))); setUsed(t.id); showToast('Message saved')
      }}>
        <Input label='Name' required value={name || ''} onChange={setName} maxLength={60} placeholder='Saturday opening' />
      </FormDialog>
    </>
  )
}
