// Phase 7: the medicine page says CareFind does not check NAFDAC registration, links to NAFDAC's register, offers a
// medicine request, and an owner's professional badge next to a business reads as the owner's, not the premises'.
import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'

vi.mock('../../modules/product-requests/ProductRequestForm.jsx', () => ({
  default: ({ searchQuery }) => <div role="dialog" aria-label="Request a product">request: {searchQuery}</div>,
}))

import MedicineChecks, { NAFDAC_GREENBOOK_URL } from '../../components/MedicineChecks.jsx'
import VerifiedBadge from '../../components/VerifiedBadge.jsx'

describe('MedicineChecks', () => {
  it('says registration is not checked here and links to NAFDAC in a new tab', () => {
    render(<MedicineChecks medicineName="Amoxicillin 500mg" />)
    expect(screen.getByText(/CareFind does not check registration/)).toBeInTheDocument()
    const link = screen.getByRole('link', { name: /NAFDAC Greenbook/ })
    expect(link).toHaveAttribute('href', NAFDAC_GREENBOOK_URL)
    expect(link).toHaveAttribute('target', '_blank')
    expect(link).toHaveAttribute('rel', expect.stringContaining('noopener'))
    expect(document.body.textContent).not.toMatch(/NAFDAC[- ]registered|NAFDAC approved/i)
  })
  it('opens a medicine request for this medicine', () => {
    render(<MedicineChecks medicineName="Amoxicillin 500mg" noSellers />)
    fireEvent.click(screen.getByRole('button', { name: 'Ask CareFind to find it' }))
    expect(screen.getByRole('dialog')).toHaveTextContent('request: Amoxicillin 500mg')
  })
})

describe('VerifiedBadge next to a business', () => {
  const pharmacist = { is_verified: true, verification_label: 'Pharmacist' }
  it('names the owner, so it is not read as a premises check', () => {
    render(<VerifiedBadge profile={pharmacist} owner />)
    expect(screen.getByText('Owner: Pharmacist')).toBeInTheDocument()
  })
  it('is unchanged elsewhere, and absent for anyone not verified', () => {
    const { container } = render(<><VerifiedBadge profile={pharmacist} /><VerifiedBadge profile={{ is_verified: false }} owner /></>)
    expect(container.textContent).toBe('Pharmacist')
  })
})
