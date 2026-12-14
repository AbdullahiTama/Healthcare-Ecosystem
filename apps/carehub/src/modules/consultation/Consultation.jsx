import { useState, useEffect } from 'react'
import { useSearchParams } from 'react-router-dom'
import { FileDown, Repeat } from 'lucide-react'
import { theme } from '../../styles/theme'
import { SectionHead, Modal, Pill, TealBtn, GhostBtn, Avatar, useToast, Toast } from '../../components/ui'
import ConsultationForm from './ConsultationForm'
import ConsultationRegister from './ConsultationRegister'
import { PharmacyDetail, SkincareDetail, parseConsultationData } from './ConsultationDetailParts'
import { pharmacyConsultationDocument, skincareConsultationDocument } from './consultationDocument'
import DocumentPreview from '../../components/documents/DocumentPreview'
import { useClients } from '../../hooks/queries'

const { navy, gray500, bg } = theme

// Consultations for the skincare, clinic, aesthetic, spa and haircare verticals. Pharmacies use Clinical Care
// (modules/clinical-care), which keeps the pharmacy consultation as a draft that saves itself until it is signed.
// A consultation opens as a document first (Print, Save PDF, Share; Part D). `documentActions` replaces the preview's
// PDF and device actions in tests.
export default function Consultation({ brand, products, staffName, documentActions }) {
  const [searchParams, setSearchParams] = useSearchParams()
  const [selected, setSelected] = useState(null)
  const [showForm, setShowForm] = useState(false)
  const [formClient, setFormClient] = useState(null)
  const [reloadKey, setReloadKey] = useState(0)
  const [preview, setPreview] = useState(null)
  // Shared, cached client list (React Query): one download for every page that
  // picks a client, instead of each page fetching all clients and hiding failures.
  const { data: clients = [] } = useClients(brand?.id)
  const { msg, type, actionLabel, onAction } = useToast()

  // Deep link from Clients.jsx ("New Consultation" in the client's file):
  // /consultation?client=<id> pre-selects that client and opens the form.
  useEffect(() => {
    const id = searchParams.get('client')
    if (!id) return
    const c = clients.find(x => x.id === id)
    setFormClient(c || null)
    setShowForm(true)
    setSearchParams({}, { replace: true })
  }, [clients, searchParams, setSearchParams])

  function openNewVisit() {
    const client = formClient || (selected ? clients.find(c => c.id === selected.client_id) : null)
    setFormClient(client || null)
    setShowForm(true)
  }

  function onSaved(saved) {
    setShowForm(false)
    setFormClient(null)
    setSelected(Array.isArray(saved) ? saved[0] : saved)
    setReloadKey(k => k + 1)
  }

  const d = selected ? parseConsultationData(selected) : {}

  const recProducts = selected?.recommended_products || []

  return (
    <div>
      <SectionHead title='Consultations' sub='Skin & aesthetic consultation forms' btn='+ New Consultation' onBtn={() => { setFormClient(null); setShowForm(true) }} />

      <ConsultationRegister brand={brand} filter='form' reloadKey={reloadKey} onSelect={setSelected}
        onNew={() => { setFormClient(null); setShowForm(true) }} emptyText='No consultations yet. Start your first consultation!' />

      {/* New consultation form */}
      <Modal show={showForm} onClose={() => { setShowForm(false); setFormClient(null) }} title='New Consultation' wide
        footer={<GhostBtn onClick={() => { setShowForm(false); setFormClient(null) }} style={{ flex: 1, padding: '12px' }}>Cancel</GhostBtn>}>
        <ConsultationForm brand={brand} products={products} staffName={staffName} initialClient={formClient} onSaved={onSaved} onCancel={() => { setShowForm(false); setFormClient(null) }} />
      </Modal>

      {/* Consultation detail */}
      <Modal show={!!selected} onClose={() => setSelected(null)} title={selected ? 'Consultation: ' + selected.client_name : ''} wide
        footer={selected ? (
          <>
            <GhostBtn onClick={() => openNewVisit()} style={{ flex: 1, padding: '12px' }}><span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}><Repeat size={14} /> New visit</span></GhostBtn>
            <TealBtn onClick={() => setPreview((selected.consultation_type === 'pharmacy' ? pharmacyConsultationDocument : skincareConsultationDocument)(selected, brand))}
              aria-label={'Consultation record for ' + selected.client_name + ': view, print, save or share'} style={{ flex: 1, padding: '12px' }}>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}><FileDown size={14} aria-hidden='true' /> Print, save or share</span>
            </TealBtn>
          </>
        ) : null}>
        {selected && (
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 18, padding: 14, borderRadius: theme.radius.lg, background: bg }}>
              <Avatar name={selected.client_name} size={46} />
              <div>
                <div style={{ fontWeight: 800, fontSize: 15, color: navy }}>{selected.client_name}</div>
                <div style={{ fontSize: 12, color: gray500 }}>{selected.consultation_date}{selected.provider_name ? ' · ' + selected.provider_name : ''}</div>
              </div>
              <div style={{ marginLeft: 'auto', display: 'flex', gap: 6 }}>
                <Pill label={selected.consultation_type === 'pharmacy' ? 'Pharmacy' : 'Skincare'} type={selected.consultation_type === 'pharmacy' ? 'blue' : 'green'} />
              </div>
            </div>

            {selected.consultation_type === 'pharmacy' ? <PharmacyDetail d={d} recProducts={recProducts} /> : <SkincareDetail d={d} recProducts={recProducts} />}
            {selected.signed_by_name && (
              <div style={{ marginTop: 8, fontSize: 12, color: gray500 }}>Completed by {selected.signed_by_name}{selected.signed_at ? ' on ' + new Date(selected.signed_at).toLocaleString() : ''}</div>
            )}
          </div>
        )}
      </Modal>

      {preview && <DocumentPreview show document={preview} actions={documentActions} onClose={() => setPreview(null)} />}
      <Toast msg={msg} type={type} actionLabel={actionLabel} onAction={onAction} />
    </div>
  )
}
