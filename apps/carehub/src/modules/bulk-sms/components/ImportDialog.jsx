// Importing contacts: choose a file, match its columns, see every row's result, say where the contacts came from, then import.
import { useMemo, useRef, useState } from 'react'
import { DataTable, GhostBtn, Input, Modal, Select, TealBtn } from '../../../components/ui'
import { Details, FormError, Grid, StatusPill } from '../../hr/components/common'
import { hrErrorMessage } from '../../hr/services/hrService'
import { readSheetRows } from '../../../lib/spreadsheet'
import { buildRowsToFixCsv } from '../../../lib/spreadsheetImport'
import { downloadBlob } from '../../business-directory/services/exportService'
import { newUuid } from '../../../lib/uuid'
import { IMPORT_FIELDS, detectColumns, readContacts, toImportPayload } from '../services/contactImport'
import { CONSENT_METHODS } from '../services/labels'
import { Notice, WordingNotice } from './shared'

const STATUS = { ready: ['Ready', 'green'], duplicate: ['Repeated', 'gray'], invalid: ['Needs fixing', 'red'] }
const csv = (text, name) => downloadBlob(text, name, 'text/csv;charset=utf-8')
const options = (o) => Object.entries(o).map(([value, label]) => ({ value, label }))

export default function ImportDialog({ businessId, repo, settings, onClose, onDone }) {
  const [file, setFile] = useState(null) // { name, raw, headers }
  const [mapping, setMapping] = useState(null)
  const [source, setSource] = useState('')
  const [method, setMethod] = useState('')
  const [declared, setDeclared] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [result, setResult] = useState(null)
  const id = useRef(newUuid()) // the same import when tried again

  const read = useMemo(() => {
    if (!file) return null
    try { return readContacts(file.raw, mapping) } catch (e) { return { error: e.message } }
  }, [file, mapping])

  async function choose(e) {
    const f = e.target.files?.[0]
    e.target.value = ''
    if (!f) return
    setBusy(true); setError('')
    try {
      const raw = await readSheetRows(f)
      const found = detectColumns(raw)
      id.current = newUuid()
      setMapping(found.mapping); setFile({ name: f.name, raw, headers: found.headers })
    } catch (err) { setError(err.message) } finally { setBusy(false) }
  }
  const needsMethod = read?.counts?.consent > 0
  async function run() {
    if (source.trim().length < 10) { setError('Say where these contacts came from (at least 10 characters).'); return }
    if (!declared) { setError('Confirm that you may hold and use these contacts.'); return }
    setBusy(true); setError('')
    try { setResult(await repo.importContacts(businessId, id.current, { fileName: file.name, source, method: needsMethod ? method : null, rows: toImportPayload(read.rows) })); onDone({ id: id.current, phones: read.rows.filter((r) => r.status === 'ready').map((r) => r.phone) }) } catch (err) { setError(hrErrorMessage(err)) } finally { setBusy(false) }
  }
  const bad = read?.rows?.filter((r) => r.status !== 'ready') || []
  const report = () => csv(buildRowsToFixCsv(IMPORT_FIELDS, bad.map((r) => ({ cells: r.cells, problem: `Row ${r.rowNumber}: ${r.problem}` }))), 'contacts-to-fix.csv')

  return (
    <Modal show wide title='Upload contacts' onClose={busy ? () => {} : onClose} preventClose={busy}
      footer={(
        <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', flexWrap: 'wrap' }}>
          <GhostBtn onClick={onClose} disabled={busy}>{result ? 'Close' : 'Cancel'}</GhostBtn>
          {file && !result && <TealBtn onClick={run} disabled={busy || !read?.counts?.ready}>{busy ? 'Uploading…' : `Upload ${read?.counts?.ready || 0} contacts`}</TealBtn>}
        </div>
      )}>
      {result ? (
        <>
          <Notice tone='success'>Upload finished.</Notice>
          <Details items={[['Added', String(result.rows_added)], ['Put back after removal', String(result.rows_updated)], ['Already customers', String(result.rows_existing_customer)], ['Repeated', String(result.rows_duplicate)], ['Not valid', String(result.rows_invalid)], ['Marketing permission recorded', String(result.consents_recorded)]]} />
          {bad.length > 0 && <p><GhostBtn onClick={report}>Download the rows not imported</GhostBtn></p>}
        </>
      ) : (
        <div style={{ display: 'grid', gap: 14 }}>
          <p style={{ margin: 0, fontSize: 13, lineHeight: 1.6 }}>Use an Excel (.xlsx) or CSV file with a name and a phone number on each row. A column called Marketing consent with yes records permission; without it, these people cannot receive marketing until you record it. Uploaded people are kept apart from your customer list.</p>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
            <label style={{ fontSize: 13, fontWeight: 700 }}>Contact file<br /><input type='file' accept='.csv,.xlsx' onChange={choose} disabled={busy} style={{ marginTop: 6, maxWidth: '100%' }} /></label>
            <GhostBtn onClick={() => csv('Name,Phone,Marketing consent\r\nAda Obi,08030000001,yes\r\n', 'contacts-template.csv')}>Download a template</GhostBtn>
          </div>
          {busy && !file && <p role='status'>Reading the file…</p>}
          {file && (
            <>
              <Grid>
                {IMPORT_FIELDS.map((f) => <Select key={f.key} label={`${f.header} column`} required={f.required} placeholder={f.required ? 'Choose a column' : 'Not in this file'} value={mapping[f.key] >= 0 ? String(mapping[f.key]) : ''}
                  onChange={(v) => setMapping((m) => ({ ...m, [f.key]: v === '' ? -1 : Number(v) }))} options={file.headers.map((h, i) => ({ value: String(i), label: h }))} />)}
              </Grid>
              {read.error ? <FormError message={read.error} /> : (
                <>
                  <p role='status' style={{ margin: 0, fontSize: 13 }}><strong>{read.counts.ready} ready</strong>, {read.counts.duplicate} repeated, {read.counts.invalid} need fixing, {read.counts.consent} with marketing permission. {bad.length > 0 && <GhostBtn onClick={report}>Download rows to fix</GhostBtn>}</p>
                  <DataTable pageSize={25} rows={read.rows.map((r) => ({ ...r, id: r.rowNumber }))} columns={[
                    { key: 'rowNumber', label: 'Row' }, { key: 'name', label: 'Name', render: (r) => r.cells.name || 'None' }, { key: 'phone', label: 'Phone', render: (r) => r.phone || r.cells.phone || 'None' },
                    { key: 'status', label: 'Result', render: (r) => <span><StatusPill map={STATUS} value={r.status} /> {r.problem}</span> },
                  ]} />
                  <Input label='Where did these contacts come from?' required value={source} onChange={setSource} placeholder='Customer register at our Yaba branch, 2026' maxLength={300} />
                  {needsMethod && <Select label='How did they agree to marketing?' value={method} onChange={setMethod} options={options(CONSENT_METHODS)} placeholder='Choose how' helperText='Leave empty to import without recording permission.' />}
                  {needsMethod && method && <WordingNotice settings={settings} />}
                  <label style={{ display: 'flex', gap: 8, fontSize: 13, lineHeight: 1.5 }}><input type='checkbox' checked={declared} onChange={(e) => setDeclared(e.target.checked)} style={{ marginTop: 3 }} /> <span>My business collected these details lawfully, and any marketing permission in the file was really given by the person.</span></label>
                </>
              )}
            </>
          )}
          <FormError message={error} />
        </div>
      )}
    </Modal>
  )
}
