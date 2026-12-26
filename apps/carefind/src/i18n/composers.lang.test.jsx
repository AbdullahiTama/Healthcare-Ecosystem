// The writing tools follow the chosen language: their own labels, hints and messages are translated, while what
// the writer types is left alone. Mocks keep these renders off the network.
import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { LanguageProvider } from './LanguageContext.jsx'

const show = vi.hoisted(() => vi.fn())
vi.mock('../config/supabaseClient', () => ({ supabase: { from: vi.fn(), rpc: vi.fn(), storage: { from: vi.fn() } } }))
vi.mock('../providers/AuthContext', () => ({ useAuth: () => ({ user: { id: 'u1', email: 'u@x.co' } }) }))
vi.mock('../components/ui', async () => {
  const actual = await vi.importActual('../components/ui')
  return { ...actual, useToast: () => ({ show }) }
})

import { PostComposer } from '../modules/social-feed/components/PostComposer.jsx'
import NewsComposer from '../modules/news-publishing/NewsComposer.jsx'

function inLanguage(code, ui) {
  localStorage.clear()
  return render(<LanguageProvider initial={code}><MemoryRouter>{ui}</MemoryRouter></LanguageProvider>)
}

describe('writing tools in other languages', () => {
  it('post composer in Hausa: post types, hint and buttons translated; an empty post is refused in Hausa', () => {
    inLanguage('ha', <PostComposer onClose={() => {}} myUsername="ada" />)
    expect(screen.getByRole('button', { name: 'Tambaya' })).toBeInTheDocument()
    expect(screen.getByRole('textbox', { name: 'Me ke zuciyarka? Yi amfani da @ don ambaton wani' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Wallafa' }))
    expect(show).toHaveBeenCalledWith('Rubuta wani abu tukuna', { type: 'warning' })
    fireEvent.click(screen.getByRole('button', { name: 'Ra\u0027ayi' }))
    expect(screen.getByRole('button', { name: 'Taurari 3' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Soke' })).toBeInTheDocument()
  })

  it('news composer in Pidgin: labels and contact note translated; a missing headline is explained in Pidgin', () => {
    inLanguage('pcm', <NewsComposer user={{ id: 'u1' }} authorName="Ada" onClose={() => {}} />)
    expect(screen.getByRole('dialog', { name: 'Send news' })).toBeInTheDocument()
    expect(screen.getByLabelText('Headline')).toHaveAttribute('placeholder', 'Headline wey clear and strong')
    expect(screen.getByText('Your contact details')).toBeInTheDocument()
    expect(screen.getByText(/Our team fit call you to check the story/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    expect(screen.getByText('Abeg add headline.')).toHaveAttribute('role', 'status')
  })
})
