import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import SafetyReportPage from './SafetyReportPage.jsx'
import ReviewStep from './steps/ReviewStep.jsx'
import ReporterStep from './steps/ReporterStep.jsx'
import PatientStep from './steps/PatientStep.jsx'
import ProductsStep from './steps/ProductsStep.jsx'
import ReactionsStep from './steps/ReactionsStep.jsx'
import { blankDraft, blankProduct, blankReaction } from './useSafetyDraft.js'
import { useState } from 'react'
import CompanyPicker from './CompanyPicker.jsx'
import { WELCOME_HEADING, STEPS } from './constants.js'

const { mockRepo } = vi.hoisted(() => ({
  mockRepo: {
    getMyProfile: vi.fn(),
    supportsNafdacFields: vi.fn(),
    getMyDrafts: vi.fn(),
    createDraft: vi.fn(),
    getDraftWithDetails: vi.fn(),
    updateDraft: vi.fn(),
    saveProduct: vi.fn(),
    saveReaction: vi.fn(),
    saveMed: vi.fn(),
    deleteProduct: vi.fn(),
    deleteReaction: vi.fn(),
    deleteMed: vi.fn(),
    createRoute: vi.fn(),
    setCandidateContact: vi.fn(),
    submit: vi.fn(),
    uploadAttachment: vi.fn(),
    removeAttachment: vi.fn(),
    signedAttachmentUrl: vi.fn(),
    searchCompanies: vi.fn(),
  },
}))

vi.mock('./repository', () => ({ safetyReportRepository: mockRepo }))
// One stable user object, as the real AuthContext provides: a fresh object on every
// call made the page's [user] effect refetch and re-render forever.
const { authUser } = vi.hoisted(() => ({ authUser: { id: 'user-1', email: 'a@example.com' } }))
vi.mock('../../providers/AuthContext', () => ({
  useAuth: () => ({ user: authUser }),
}))

function renderPage() {
  return render(
    <MemoryRouter>
      <SafetyReportPage />
    </MemoryRouter>
  )
}

const validDraft = {
  reporter: { name: 'Ada', qualification: 'consumer', phone: '0801', email: '', consentFollowup: true, anonymousConfirmed: false, facilityName: '' },
  patient: { identifier: 'AB', gender: 'female', age: '34', dob: '', ageGroup: '' },
  products: [{ brandName: 'Ampiclox', company: { kind: 'unknown', businessId: '', businessName: '', candidateName: '' } }],
  reactions: [{
    description: 'Rash', severity: 'moderate', outcome: 'recovering',
    seriousness: { death: 'no', life_threatening: 'no', hospitalization: 'no', disability: 'no', congenital_anomaly: 'no', other_medically_important: 'no' },
  }],
  meds: [],
  extra: { conditions: '', notes: '' },
  attachments: [],
}

beforeEach(() => {
  vi.clearAllMocks()
  window.scrollTo = vi.fn()
  mockRepo.supportsNafdacFields.mockResolvedValue(true)
  mockRepo.getMyProfile.mockResolvedValue({ display_name: 'Ada' })
  mockRepo.getMyDrafts.mockResolvedValue([])
  mockRepo.createDraft.mockResolvedValue({ report_id: 'r1', report_number: 'ADR-2026-000001' })
  mockRepo.updateDraft.mockResolvedValue({ report_number: 'ADR-2026-000001' })
})

describe('SafetyReportPage welcome', () => {
  it('shows the approved heading, safety explanation and emergency note', async () => {
    renderPage()
    expect(await screen.findByText(WELCOME_HEADING)).toBeTruthy()
    expect(screen.getByText(/monitor medicine safety/i)).toBeTruthy()
    // "not" is bold, so the sentence spans elements: match the paragraph's whole text.
    expect(screen.getByText((_, el) => el?.tagName === 'P' && /does not prove/i.test(el.textContent))).toBeTruthy()
    expect(screen.getByRole('note').textContent).toMatch(/not an emergency service/i)
    expect(screen.getByRole('button', { name: /start report/i })).toBeTruthy()
  })

  it('offers Continue draft when a draft exists', async () => {
    mockRepo.getMyDrafts.mockResolvedValue([{ report_id: 'd9', created_at: new Date().toISOString() }])
    renderPage()
    expect(await screen.findByRole('button', { name: /continue draft/i })).toBeTruthy()
  })

  it('starts a new draft and opens the reporter step', async () => {
    renderPage()
    fireEvent.click(await screen.findByRole('button', { name: /start report/i }))
    expect(await screen.findByText('About you (the reporter)')).toBeTruthy()
    expect(mockRepo.createDraft).toHaveBeenCalledTimes(1)
    const payload = mockRepo.createDraft.mock.calls[0][0]
    expect(payload.reporter.email).toBe('a@example.com')
  })

  it('blocks continue until the reporter step is complete', async () => {
    renderPage()
    fireEvent.click(await screen.findByRole('button', { name: /start report/i }))
    await screen.findByText('About you (the reporter)')
    fireEvent.click(screen.getByRole('button', { name: /save & continue/i }))
    expect(await screen.findByText(/please complete/i)).toBeTruthy()
    expect(screen.queryByText(/person affected/i)).toBeNull()
    expect(mockRepo.updateDraft).not.toHaveBeenCalled()
  })

  it('autosaves once after a change, then stays quiet', async () => {
    renderPage()
    fireEvent.click(await screen.findByRole('button', { name: /start report/i }))
    await screen.findByText('About you (the reporter)')
    expect(mockRepo.updateDraft).not.toHaveBeenCalled()
    // The profile’s name is offered, not split for the reporter.
    expect(screen.getByText(/We have “Ada” for you/)).toBeTruthy()
    fireEvent.change(screen.getByLabelText(/given name/i), { target: { value: 'Ada' } })
    await waitFor(() => expect(mockRepo.updateDraft).toHaveBeenCalledTimes(1), { timeout: 8000 })
    await new Promise((r) => setTimeout(r, 2500))
    expect(mockRepo.updateDraft).toHaveBeenCalledTimes(1)
  }, 20000)
})

describe('ReviewStep', () => {
  it('enables submit for a complete draft and forwards submit', () => {
    const onSubmit = vi.fn()
    const onEdit = vi.fn()
    render(<ReviewStep draft={validDraft} missing={[]} onEdit={onEdit} onSubmit={onSubmit} submitting={false} submitError={null} />)
    const btn = screen.getByRole('button', { name: /submit safety report/i })
    expect(btn.disabled).toBe(false)
    fireEvent.click(btn)
    expect(onSubmit).toHaveBeenCalledTimes(1)
    expect(screen.getByText('Ampiclox')).toBeTruthy()
  })

  it('disables submit and links each missing item to its step', () => {
    const onEdit = vi.fn()
    const missing = [{ step: STEPS.PRODUCTS, label: 'Product brand name' }]
    render(<ReviewStep draft={{ ...validDraft, products: [] }} missing={missing} onEdit={onEdit} onSubmit={() => {}} submitting={false} submitError={null} />)
    expect(screen.getByRole('button', { name: /submit safety report/i }).disabled).toBe(true)
    // The section also has its own Edit button; this checks the link in the missing-items list.
    const missingList = screen.getByRole('alert', { name: /missing information/i })
    fireEvent.click(within(missingList).getByRole('button', { name: /edit Medicine or product/i }))
    expect(onEdit).toHaveBeenCalledWith(STEPS.PRODUCTS)
  })
})

describe('a company entered by hand is saved with its reviewer-only contact (carehub_20270422)', () => {
  const resumable = (route) => ({
    report_id: 'd9', report_number: 'ADR-2026-000009',
    reporter_name: 'Ada', reporter_given_name: 'Ada', reporter_qualification: 'consumer', reporter_phone: '0801', reporter_consent_followup: true,
    patient_identifier: 'AB', patient_gender: 'female', patient_age: 34, patient_age_unit: 'year',
    products: [{ product_id: 'p1', product_brand_name: 'Ampiclox' }],
    reactions: [], meds: [], photos: [],
    routes: route ? [{ route_id: 'rt1', product_id: 'p1', ...route }] : [],
  })
  async function toProducts(route) {
    mockRepo.getMyDrafts.mockResolvedValue([{ report_id: 'd9', created_at: new Date().toISOString() }])
    mockRepo.getDraftWithDetails.mockResolvedValue(resumable(route))
    mockRepo.saveProduct.mockResolvedValue({ product_id: 'p1' })
    mockRepo.createRoute.mockResolvedValue({ route_id: 'rt1', selection_kind: 'unverified_candidate', status: 'pending' })
    mockRepo.setCandidateContact.mockResolvedValue({ route_id: 'rt1', contact_provided: true })
    renderPage()
    fireEvent.click(await screen.findByRole('button', { name: /continue draft/i }))
    await screen.findByText('About you (the reporter)')
    fireEvent.click(screen.getByRole('button', { name: /save & continue/i }))
    await screen.findByRole('heading', { name: 'About the person affected' })
    fireEvent.click(screen.getByRole('button', { name: /save & continue/i }))
    await screen.findByText('Company not listed? Enter company manually.')
  }
  const contactBox = () => screen.getByLabelText(/company’s safety or contact e-mail/i)

  it('sends the typed name as a candidate and the contact for the reviewer', async () => {
    await toProducts({ selection_kind: 'unverified_candidate', candidate_name: 'Acme Pharm', status: 'pending' })
    expect(screen.getByPlaceholderText(/exactly as printed/i).value).toBe('Acme Pharm')
    fireEvent.change(contactBox(), { target: { value: ' pv@acme.com ' } })
    fireEvent.click(screen.getByRole('button', { name: /save & continue/i }))
    await waitFor(() => expect(mockRepo.setCandidateContact).toHaveBeenCalledWith('rt1', 'pv@acme.com'))
    expect(mockRepo.createRoute).toHaveBeenCalledWith(expect.objectContaining({ kind: 'unverified_candidate', candidateName: 'Acme Pharm', businessId: null }))
  })

  it('a resumed draft with the contact field left empty does not erase the contact given before', async () => {
    await toProducts({ selection_kind: 'unverified_candidate', candidate_name: 'Acme Pharm', status: 'pending' })
    fireEvent.click(screen.getByRole('button', { name: /save & continue/i }))
    await waitFor(() => expect(mockRepo.createRoute).toHaveBeenCalled())
    expect(mockRepo.setCandidateContact).not.toHaveBeenCalled()
  })

  it('an invalid contact stops the step with a message, and nothing is sent', async () => {
    await toProducts({ selection_kind: 'unverified_candidate', candidate_name: 'Acme Pharm', status: 'pending' })
    fireEvent.change(contactBox(), { target: { value: 'pv@acme' } })
    fireEvent.blur(contactBox())
    expect(screen.getByText(/Enter the company’s e-mail address/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /save & continue/i }))
    expect(await screen.findByText(/check any contact e-mail you gave/i)).toBeTruthy()
    expect(mockRepo.setCandidateContact).not.toHaveBeenCalled()
  })
})

describe('CompanyPicker', () => {
  const base = { kind: 'unknown', businessId: '', businessName: '', candidateName: '' }

  it('offers "Company not listed? Enter company manually.", says it awaits verification, and clears the contact on "I don’t know"', () => {
    const onChange = vi.fn()
    const value = { ...base, kind: 'unverified_candidate', candidateName: 'Acme Labs', candidateEmail: 'pv@acme.com' }
    render(<CompanyPicker value={value} onChange={onChange} searchCompanies={mockRepo.searchCompanies} />)
    expect(screen.getByText('Company not listed? Enter company manually.')).toBeTruthy()
    expect(screen.getByText(/Awaiting recipient verification: no company receives your report/)).toBeTruthy()
    expect(screen.getByText('Only CareHub reviewers see it, to confirm the company. Your report is not sent to this address.')).toBeTruthy()
    expect(screen.queryByText(/can’t find the company/)).toBeNull()
    fireEvent.click(screen.getByText('I don’t know'))
    expect(onChange).toHaveBeenCalledWith({ kind: 'unknown', businessId: '', businessName: '', candidateName: '', candidateEmail: '' })
  })

  it('stores manual text as an unverified candidate', () => {
    const onChange = vi.fn()
    // The picker is controlled: pass the parent's new value back, as the report page does.
    let value = base
    const picker = () => <CompanyPicker value={value} onChange={(v) => { value = v; onChange(v) }} searchCompanies={mockRepo.searchCompanies} />
    const { rerender } = render(picker())
    fireEvent.click(screen.getByText('Company not listed? Enter company manually.'))
    rerender(picker())
    fireEvent.change(screen.getByPlaceholderText(/exactly as printed/i), { target: { value: 'Acme Labs' } })
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ kind: 'unverified_candidate', candidateName: 'Acme Labs' }))
  })

  it('searches registered companies and selects one verified pick', async () => {
    mockRepo.searchCompanies.mockResolvedValue([{ business_id: 'b1', business_name: 'Fidson', business_type: 'manufacturer_importer', city: 'Lagos', state: 'Lagos', matched_alias: null }])
    const onChange = vi.fn()
    let value = { ...base, kind: 'verified' }
    const { rerender } = render(<CompanyPicker value={value} onChange={(v) => { value = v; onChange(v) }} searchCompanies={mockRepo.searchCompanies} />)
    fireEvent.change(screen.getByLabelText(/search registered companies/i), { target: { value: 'Fidson' } })
    await waitFor(() => expect(mockRepo.searchCompanies).toHaveBeenCalledWith('Fidson', 10))
    rerender(<CompanyPicker value={value} onChange={onChange} searchCompanies={mockRepo.searchCompanies} />)
    fireEvent.click(await screen.findByRole('option', { name: /fidson/i }))
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ kind: 'verified', businessId: 'b1', businessName: 'Fidson' }))
  })
})

describe('ReporterStep anonymous facility', () => {
  const base = { name: '', qualification: '', phone: '', email: '', consentFollowup: null, anonymousConfirmed: false, facilityName: '' }

  it('hides the facility field until anonymity is chosen', () => {
    render(<ReporterStep value={base} onChange={() => {}} />)
    expect(screen.queryByLabelText(/facility name/i)).toBeNull()
  })

  it('states that only the name is withheld and own contact is still required', () => {
    render(<ReporterStep value={{ ...base, anonymousConfirmed: true }} onChange={() => {}} />)
    expect(screen.getByLabelText(/facility name/i)).toBeTruthy()
    expect(screen.getByText(/only your name is withheld/i)).toBeTruthy()
    expect(screen.queryByText(/their contact above is used/i)).toBeNull()
  })
})

describe('the fields of NAFDAC’s form (carehub_20270459)', () => {
  // A step with the state its page keeps for it.
  function Medicines({ first, others = [], seen }) {
    const [v, setV] = useState({ products: first, meds: others })
    seen.current = v
    return <ProductsStep extended value={v.products} meds={v.meds} searchCompanies={mockRepo.searchCompanies}
      onChange={(products) => setV((x) => ({ ...x, products }))} onMeds={(meds) => setV((x) => ({ ...x, meds }))} onMove={(products, meds) => setV({ products, meds })} />
  }
  function Reactions({ seen }) {
    const [v, setV] = useState([blankReaction()])
    seen.current = v
    return <ReactionsStep extended value={v} onChange={setV} narrative="" onNarrative={() => {}} />
  }

  it('unticking “Probably causing the reaction” moves the medicine, with its answers and without its saved id', () => {
    const seen = {}
    render(<Medicines seen={seen} first={[{ ...blankProduct(), product_id: 'p1', brandName: 'A', dose: '5 ml' }, { ...blankProduct(), brandName: 'B' }]} />)
    const boxes = () => screen.getAllByRole('checkbox', { name: /probably causing the reaction/i })
    expect(boxes().map((b) => b.checked)).toEqual([true, true])
    fireEvent.click(boxes()[0])
    expect(seen.current.products.map((p) => p.brandName)).toEqual(['B'])
    expect(seen.current.meds[0]).toMatchObject({ brandName: 'A', dose: '5 ml' })
    expect(seen.current.meds[0]).not.toHaveProperty('product_id')
    fireEvent.click(boxes()[0]) // B: none is suspected now
    expect(screen.getByRole('alert').textContent).toMatch(/at least one medicine/)
    fireEvent.click(boxes()[0])
    expect(seen.current.products).toHaveLength(1)
  })

  it('offers the exact actions, and keeps a route typed before the list existed', () => {
    render(<Medicines seen={{}} first={[{ ...blankProduct(), brandName: 'A', route: 'by mouth' }]} />)
    expect([...screen.getByLabelText(/what was done with this medicine/i).options].slice(1).map((o) => o.text))
      .toEqual(['Stopped taking the medicine', 'Dose reduced', 'Dose increased', 'Dose not changed', 'Unknown', 'Not applicable'])
    expect(screen.getByLabelText(/how it was taken/i).value).toBe('by mouth')
  })

  it('shows the seriousness criteria only after Yes, and clears them on No', () => {
    const seen = {}
    render(<Reactions seen={seen} />)
    expect(screen.queryByText(/what made it serious/i)).toBeNull()
    fireEvent.click(screen.getByRole('radio', { name: /^yes/i }))
    fireEvent.click(screen.getByRole('checkbox', { name: /life threatening/i }))
    expect(seen.current[0].seriousness).toMatchObject({ life_threatening: 'yes', death: 'no' })
    fireEvent.click(screen.getByRole('radio', { name: /^no$/i }))
    expect(screen.queryByText(/what made it serious/i)).toBeNull()
    expect(new Set(Object.values(seen.current[0].seriousness))).toEqual(new Set(['no']))
    fireEvent.click(screen.getByRole('radio', { name: /not sure/i }))
    expect(new Set(Object.values(seen.current[0].seriousness))).toEqual(new Set(['not_sure']))
  })

  it('asks for an age unit and a country, and about pregnancy unless the person is male', () => {
    const patient = blankDraft().patient
    const { rerender } = render(<PatientStep extended value={patient} onChange={() => {}} />)
    expect([...screen.getByLabelText('Age unit').options].slice(1).map((o) => o.text)).toEqual(['Year', 'Month', 'Week', 'Day', 'Hour'])
    expect(screen.getByLabelText(/country where the reaction started/i).value).toBe('')
    expect(screen.getByText(/was the person pregnant/i)).toBeTruthy()
    rerender(<PatientStep extended value={{ ...patient, gender: 'male' }} onChange={() => {}} />)
    expect(screen.queryByText(/was the person pregnant/i)).toBeNull()
  })

  it('before the migration the earlier form is shown', async () => {
    mockRepo.supportsNafdacFields.mockResolvedValue(false)
    renderPage()
    fireEvent.click(await screen.findByRole('button', { name: /start report/i }))
    expect(await screen.findByLabelText(/your name/i)).toBeTruthy()
    expect(screen.queryByLabelText(/given name/i)).toBeNull()
  })
})
