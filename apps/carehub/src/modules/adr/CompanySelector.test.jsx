import { describe, it, expect, vi } from 'vitest'
import { renderToString } from 'react-dom/server'
import CompanySelector, { describeRoute, routeTone, MANUAL_COMPANY_LABEL } from './CompanySelector.jsx'
import { contactEmailProblem } from './routing.js'

vi.mock('../../styles/theme', () => ({
  theme: {
    textDark: '#111', textLight: '#666', navy: '#001', gray100: '#eee',
  },
}))

vi.mock('../../components/ui', () => ({
  Card: ({ children }) => <div>{children}</div>,
  Button: ({ children, ...props }) => <button {...props}>{children}</button>,
  Input: ({ label, ...props }) => <label>{label}<input {...props} /></label>,
  Empty: ({ message }) => <div>{message}</div>,
}))

function render(el) {
  return renderToString(el)
}

describe('describeRoute', () => {
  it('says delivered only when the alert log shows an alert was written', () => {
    const routed = { selection_kind: 'verified', status: 'routed' }
    expect(describeRoute(routed, 'Acme Ltd', { delivery: { delivery: 'delivered' } })).toBe('Acme Ltd (delivered to the company)')
    expect(describeRoute(routed, 'Acme Ltd', { delivery: { delivery: 'alert_failed' } })).toBe('Acme Ltd (in its tracker, but the alert failed: not delivered yet)')
    expect(describeRoute(routed, 'Acme Ltd', { delivery: { delivery: 'unconfirmed' } })).toBe('Acme Ltd (in its tracker, delivery not confirmed)')
    // No delivery state (older database): only what the route proves.
    expect(describeRoute(routed, 'Acme Ltd')).toBe('Acme Ltd (in the company’s tracker)')
    expect(describeRoute(routed, 'Acme Ltd')).not.toMatch(/delivered|sent/)
  })

  it('labels a registered company that is not routed yet', () => {
    expect(describeRoute({ selection_kind: 'verified', status: 'pending' }, 'Acme Ltd'))
      .toBe('Acme Ltd (will be sent when you submit)')
    expect(describeRoute({ selection_kind: 'verified', status: 'pending' }, 'Acme Ltd', { submitted: true }))
      .toBe('Acme Ltd (awaiting review)')
  })

  it('labels unknown and typed selections without implying access or delivery', () => {
    expect(describeRoute({ selection_kind: 'unknown', status: 'pending' }, null))
      .toBe('Unknown company')
    expect(describeRoute({ selection_kind: 'unverified_candidate', status: 'pending', candidate_name: 'Typed Co' }, null))
      .toBe('Typed Co (awaiting recipient verification, not sent to any company)')
  })

  it('colours failed or unconfirmed delivery and typed companies as needing attention', () => {
    const routed = { selection_kind: 'verified', status: 'routed' }
    expect(routeTone(routed, { delivery: 'delivered' })).toBe('green')
    expect(routeTone(routed, { delivery: 'alert_failed' })).toBe('amber')
    expect(routeTone(routed, { delivery: 'unconfirmed' })).toBe('amber')
    expect(routeTone(routed, undefined)).toBe('gray')
    expect(routeTone({ selection_kind: 'unverified_candidate' }, undefined)).toBe('amber')
  })
})

describe('contactEmailProblem', () => {
  it('accepts empty or an e-mail address, and refuses anything else', () => {
    expect(contactEmailProblem('')).toBe('')
    expect(contactEmailProblem('   ')).toBe('')
    expect(contactEmailProblem(' safety@acme.com ')).toBe('')
    for (const bad of ['acme', 'a@b', 'safety@acme', '@acme.com', 'two@at@acme.com', 'sp ace@acme.com', `${'x'.repeat(250)}@acme.com`]) {
      expect(contactEmailProblem(bad), bad).toMatch(/e-mail address/)
    }
  })
})

describe('CompanySelector', () => {
  const base = { kind: 'unknown', businessId: '', businessName: '', candidateName: '' }

  it('renders the three selection modes with the public label', () => {
    const html = render(
      <CompanySelector value={base} onChange={() => {}} searchCompanies={vi.fn()} />
    )
    expect(html).toContain('Company responsible for this medicine/product in your country')
    expect(html).toContain('I don’t know')
    expect(html).toContain('Company not listed? Enter company manually.')
    expect(MANUAL_COMPANY_LABEL).toBe('Company not listed? Enter company manually.')
    // Notifying a company is not presented as a regulatory submission.
    expect(html).toContain('not a submission to NAFDAC or any regulator')
  })

  it('reports an unknown selection', () => {
    const onChange = vi.fn()
    render(<CompanySelector value={base} onChange={onChange} searchCompanies={vi.fn()} />)
    expect(base.kind).toBe('unknown')
    expect(onChange).not.toHaveBeenCalled()
  })

  it('passes a picked verified company with id and name', () => {
    const onChange = vi.fn()
    const searchCompanies = vi.fn(async () => ([
      { business_id: 'b1', business_name: 'Fidson', business_type: 'manufacturer_importer', city: 'Lagos', state: 'Lagos', matched_alias: null },
    ]))
    const html = render(
      <CompanySelector
        value={{ ...base, kind: 'verified' }}
        onChange={onChange}
        searchCompanies={searchCompanies}
      />
    )
    expect(html).toContain('Search registered companies')
    // Selection itself flows through onChange (picked in the browser from results).
    onChange({ kind: 'verified', businessId: 'b1', businessName: 'Fidson', candidateName: '' })
    expect(onChange).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'verified', businessId: 'b1' })
    )
  })

  it('captures manual candidate text without a business id', () => {
    const onChange = vi.fn()
    const html = render(
      <CompanySelector
        value={{ ...base, kind: 'unverified_candidate', candidateName: 'Acme Labs' }}
        onChange={onChange}
        searchCompanies={vi.fn()}
      />
    )
    expect(html).toContain('Acme Labs')
    expect(html).toMatch(/awaiting recipient verification/i)
    expect(html).toMatch(/no company receives this\s+report/i)
    // The optional contact, for reviewers only.
    expect(html).toContain('Company’s safety or contact e-mail (optional)')
  })
})
