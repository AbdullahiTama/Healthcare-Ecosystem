import { useRef, useState } from 'react'
import { FileImage, Upload } from 'lucide-react'
import { theme } from '../../styles/theme'
import { Card, Inp, TealBtn, GhostBtn, Modal } from '../../components/ui'
import { useLoad, sectionTitle, muted } from '../hospital/nursing/shared'
import { diagnosticsRepository } from './repository'
import { FILE_ACCEPT, FILE_LIMIT, fileType, sizeText } from './service'
import { useAction, when } from './shared'

// The files of one examination (kind 'imaging'), laboratory test ('lab') or piece of equipment ('equipment'), in a private
// store: each opening is recorded and gives a link that works for two minutes. The service's staff add and remove (with a
// reason); a doctor opens them once the report or result is released. Nothing is shown until the database keeps files.
export default function DiagnosticFiles({ kind = 'imaging', subjectId, title = 'Images and files', of = '', canAdd = false, toast, repository = diagnosticsRepository }) {
  const load = useLoad(() => repository.files(kind, subjectId), `${kind}/${subjectId}`, { label: 'DiagnosticFiles' })
  const input = useRef(null)
  const [progress, setProgress] = useState('')
  const [remove, setRemove] = useState(null) // { file, reason }
  const { busy, run } = useAction(toast, 'DiagnosticFiles')
  if (load.status === 'loading') return null
  if (load.status === 'error') return <div role='alert' style={muted}>The files could not be loaded. <GhostBtn onClick={load.reload}>Try again</GhostBtn></div>
  if (!load.data) return null
  const kept = load.data.filter((f) => !f.removed_at)
  const removed = load.data.filter((f) => f.removed_at)
  if (!canAdd && !kept.length) return null

  async function add(list) {
    const files = [...list]
    for (const [i, file] of files.entries()) {
      const type = await fileType(file).catch(() => '')
      if (!type || file.size > FILE_LIMIT) {
        toast(!type ? `${file.name} is not a JPEG, PNG, WebP, PDF or DICOM file.` : `${file.name} is larger than 50 MB.`, { type: 'warning' })
        continue
      }
      setProgress(`Adding ${i + 1} of ${files.length}…`)
      if (await run(() => repository.addFile(kind, subjectId, file, type), `${file.name} added.`) === undefined) break
    }
    setProgress('')
    if (input.current) input.current.value = ''
    load.reload()
  }
  async function open(f) {
    // The tab opens on the click itself, so it is not blocked, and gets its address once the link is ready.
    const tab = window.open('', '_blank')
    if (tab) tab.opener = null
    const url = await run(() => repository.openFile(f.id))
    if (url && tab) tab.location.replace(url)
    else if (tab) tab.close()
    else if (url) toast('Allow pop-ups for CareHub to open the file.', { type: 'warning' })
  }
  async function confirmRemove() {
    if (!remove.reason.trim()) { toast('Say why the file is removed.', { type: 'warning' }); return }
    if (await run(() => repository.removeFile(remove.file.id, remove.reason.trim()), 'Removed.') !== undefined) { setRemove(null); load.reload() }
  }

  return (
    <Card style={{ padding: '12px 16px', display: 'grid', gap: 8, margin: '10px 0' }} aria-label={of ? `${title} of ${of}` : title}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <div style={{ ...sectionTitle, fontSize: 14 }}>{title} ({kept.length})</div>
        {canAdd && (
          <>
            <input ref={input} type='file' multiple accept={FILE_ACCEPT} onChange={(e) => add(e.target.files)} aria-label={of ? `Choose files for ${of}` : 'Choose images or files'} style={{ display: 'none' }} />
            <GhostBtn onClick={() => input.current?.click()} aria-label={of ? `Add files for ${of}` : undefined} disabled={busy || !!progress}><Upload size={14} aria-hidden='true' /> {progress || 'Add files'}</GhostBtn>
          </>
        )}
      </div>
      {!kept.length && <div style={muted}>JPEG, PNG, WebP, PDF or DICOM, up to 50 MB each.</div>}
      <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
        {kept.map((f) => (
          <li key={f.id} style={{ display: 'flex', justifyContent: 'space-between', gap: 8, alignItems: 'center', flexWrap: 'wrap', borderTop: `1px solid ${theme.border}`, padding: '6px 0' }}>
            <span style={{ display: 'flex', gap: 8, alignItems: 'center', minWidth: 0, fontSize: 13, color: theme.navy, overflowWrap: 'anywhere' }}><FileImage size={16} aria-hidden='true' style={{ flexShrink: 0 }} />
              <span>{f.file_name}<span style={{ ...muted, display: 'block' }}>{sizeText(f.size_bytes)} · {f.by} · {when(f.created_at)}</span></span></span>
            <span style={{ display: 'flex', gap: 6 }}>
              <GhostBtn onClick={() => open(f)} disabled={busy} aria-label={`Open ${f.file_name}`}>Open</GhostBtn>
              {canAdd && <GhostBtn onClick={() => setRemove({ file: f, reason: '' })} disabled={busy} aria-label={`Remove ${f.file_name}`}>Remove</GhostBtn>}
            </span>
          </li>
        ))}
      </ul>
      {canAdd && removed.map((f) => <div key={f.id} style={muted}>{f.file_name}: removed by {f.removed_by} ({f.removed_reason})</div>)}
      <Modal show={!!remove} onClose={() => { if (!busy) setRemove(null) }} title='Remove this file?'
        footer={<><GhostBtn onClick={() => setRemove(null)} disabled={busy}>Cancel</GhostBtn><TealBtn onClick={confirmRemove} disabled={busy}>Remove file</TealBtn></>}>
        {remove && <div style={{ display: 'grid', gap: 10 }}><div style={{ fontSize: 14 }}>{remove.file.file_name} can no longer be opened. The record of it stays.</div>
          <Inp id='file-reason' label='Reason *' value={remove.reason} onChange={(v) => setRemove((r) => ({ ...r, reason: v }))} /></div>}
      </Modal>
    </Card>
  )
}
