// The admin's health content label form (Phase 11.3). The database enforces the rules; these tests guard what the form
// sends, the reviewer list's loading, error and empty states, and the "not available yet" state before the migration.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react'

const repo = vi.hoisted(() => ({ setNewsLabel: vi.fn(), listNewsReviewers: vi.fn() }))
vi.mock('../../repositories/contentRepository', () => ({ contentRepository: repo }))

import NewsLabelPanel, { labelProblem } from './NewsLabelPanel.jsx'

const ID = '30000000-0000-4000-8000-000000000003'
const story = (over = {}) => ({ id: ID, content_label: 'news', label_source_name: null, label_source_url: null, sponsor_name: null, clinical_reviewer_id: null, clinical_reviewed_at: null, ...over })
const choose = (name) => fireEvent.click(screen.getByRole('radio', { name: new RegExp(name) }))

beforeEach(() => {
  repo.setNewsLabel.mockReset().mockResolvedValue({})
  repo.listNewsReviewers.mockReset().mockResolvedValue([])
})
afterEach(cleanup)

describe('labelProblem', () => {
  const base = { label: 'news', sourceName: '', sourceUrl: '', reviewerId: '', sponsorName: '' }
  it.each([
    [{ ...base }, null],
    [{ ...base, label: 'official_public_health', sourceUrl: 'https://ncdc.gov.ng' }, 'Name the official source.'],
    [{ ...base, label: 'official_public_health', sourceName: 'NCDC', sourceUrl: 'http://ncdc.gov.ng' }, 'Link the official page (an address starting with https://).'],
    [{ ...base, label: 'official_public_health', sourceName: 'NCDC', sourceUrl: 'https://ncdc.gov.ng/x' }, null],
    [{ ...base, label: 'clinician_reviewed' }, 'Choose the reviewer.'],
    [{ ...base, label: 'sponsored', sponsorName: ' ' }, 'Name the sponsor.'],
  ])('%o → %s', (d, expected) => expect(labelProblem(d)).toBe(expected))
})

describe('NewsLabelPanel', () => {
  it('says labels are not available before the database update, and offers no form', () => {
    const { content_label, ...old } = story()
    render(<NewsLabelPanel story={old} />)
    expect(screen.getByText(/Not available yet/)).toBeInTheDocument()
    expect(screen.queryByRole('radio')).toBeNull()
  })

  it('does not send an unchanged label', () => {
    render(<NewsLabelPanel story={story()} />)
    expect(screen.getByRole('button', { name: 'Save label' })).toBeDisabled()
  })

  it('sends a sponsored label with the sponsor, then tells the screen to reload', async () => {
    const onSaved = vi.fn(); const showToast = vi.fn()
    render(<NewsLabelPanel story={story()} onSaved={onSaved} showToast={showToast} />)
    choose('Sponsored')
    fireEvent.click(screen.getByRole('button', { name: 'Save label' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Name the sponsor.')
    expect(repo.setNewsLabel).not.toHaveBeenCalled()
    fireEvent.change(screen.getByLabelText('Sponsor'), { target: { value: 'Acme Pharma' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save label' }))
    await waitFor(() => expect(onSaved).toHaveBeenCalled())
    expect(repo.setNewsLabel).toHaveBeenCalledWith(ID, expect.objectContaining({ label: 'sponsored', sponsorName: 'Acme Pharma' }))
    expect(showToast).toHaveBeenCalledWith('Label saved.', { type: 'success' })
  })

  it('lists only the verified reviewers the server returns, and sends the one chosen', async () => {
    repo.listNewsReviewers.mockResolvedValue([{ id: 'r1', full_name: 'Dr Amina Bello', verification_label: 'Pharmacist' }])
    render(<NewsLabelPanel story={story()} />)
    choose('Reviewed by a clinician')
    expect(screen.getByRole('status')).toHaveTextContent('Loading verified professionals')
    const select = await screen.findByLabelText(/Reviewer/)
    fireEvent.change(select, { target: { value: 'r1' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save label' }))
    await waitFor(() => expect(repo.setNewsLabel).toHaveBeenCalledWith(ID, expect.objectContaining({ label: 'clinician_reviewed', reviewerId: 'r1' })))
  })

  it('says when no professional has been verified yet', async () => {
    render(<NewsLabelPanel story={story()} />)
    choose('Reviewed by a clinician')
    expect(await screen.findByText(/No professional has been verified yet/)).toBeInTheDocument()
  })

  it('says when the reviewer list cannot be loaded', async () => {
    repo.listNewsReviewers.mockRejectedValue(new Error('Could not load verified professionals.'))
    render(<NewsLabelPanel story={story()} />)
    choose('Reviewed by a clinician')
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not load verified professionals.')
  })

  it('shows the server\'s refusal and keeps the form', async () => {
    repo.setNewsLabel.mockRejectedValue(new Error('The link must start with https://'))
    render(<NewsLabelPanel story={story()} />)
    choose('Official public health')
    fireEvent.change(screen.getByLabelText('Official source'), { target: { value: 'NCDC' } })
    fireEvent.change(screen.getByLabelText('Link to the official page'), { target: { value: 'https://ncdc.gov.ng' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save label' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('The link must start with https://')
    expect(screen.getByLabelText('Official source')).toHaveValue('NCDC')
  })
})
