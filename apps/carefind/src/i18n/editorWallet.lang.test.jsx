// The news block editor, the co-author picker and the wallet follow the chosen language,
// while money stays in English until a named reviewer has checked a translation.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, act, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { LanguageProvider } from './LanguageContext.jsx'
import ArticleEditor from '../modules/news-publishing/ArticleEditor.jsx'
import ContributorPicker from '../modules/news-publishing/ContributorPicker.jsx'
import Wallet from '../modules/wallet-payments/Wallet.jsx'

vi.mock('../config/supabaseClient.js', () => ({
  supabase: { auth: { getSession: vi.fn(async () => ({ data: { session: null } })) } },
}))
vi.mock('../providers/AuthContext.jsx', () => {
  const auth = { user: { id: 'u1' }, loading: false } // one object, as the real provider keeps it
  return { useAuth: () => auth }
})
vi.mock('../hooks/useHeaderIdentity.js', () => ({ useHeaderIdentity: () => ({ myUsername: 'me', myAvatar: null, unreadNotifs: 0 }) }))
vi.mock('../components/layout/AppShell.jsx', () => ({ default: ({ children }) => <div>{children}</div> }))
vi.mock('../components/BottomNav.jsx', () => ({ default: () => null }))
// Like react-query, return the same objects on every render so the wallet's effects settle.
vi.mock('../hooks/queries.js', () => {
  const wallet = { data: { balance: 3 }, isLoading: false }
  const transactions = { data: [], isLoading: false }
  const banks = { data: [], isLoading: false, isError: false, refetch: () => {} }
  return {
    useWalletData: () => wallet,
    useTransactions: () => transactions,
    useBanks: () => banks,
    keys: { wallet: () => ['wallet'], transactions: () => ['tx'] },
  }
})

beforeEach(() => { localStorage.clear() })
afterEach(() => { localStorage.clear() })

describe('news block editor in Hausa', () => {
  it('names the toolbar, the insert buttons and the image fields in Hausa', () => {
    const body = JSON.stringify([
      { id: 'a', type: 'text', content: 'Rubutu' },
      { id: 'b', type: 'image', url: 'https://example.test/x.jpg', alt: '', caption: '' },
      { id: 'c', type: 'text', content: '' },
    ])
    render(<LanguageProvider initial="ha"><ArticleEditor value={body} onChange={() => {}} onUploadImage={async () => ({})} /></LanguageProvider>)

    const toolbar = screen.getByRole('toolbar', { name: 'Tsarin rubutu' })
    expect(within(toolbar).getByRole('button', { name: 'Mai kauri' })).toBeInTheDocument()
    expect(within(toolbar).getByRole('button', { name: 'Haskaka da rawaya' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Hoto$/ })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Zane$/ })).toBeInTheDocument()
    expect(screen.getByLabelText(/^Bayanin hoto/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Cire hoto' })).toBeInTheDocument()
    expect(screen.getAllByRole('textbox', { name: 'Rubutun makala' }).length).toBeGreaterThan(0)
  })
})

describe('co-author picker in Pidgin', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  it('labels the authors and reports an empty search in Pidgin, keeping names as written', async () => {
    const search = vi.fn(async () => [])
    render(
      <LanguageProvider initial="pcm">
        <ContributorPicker value={[]} onChange={() => {}} lead={{ id: 'l', name: 'Joseph Bello' }} search={search} />
      </LanguageProvider>
    )
    expect(screen.getByText('Writers')).toBeInTheDocument()
    expect(screen.getByText('Main writer')).toBeInTheDocument()
    expect(screen.getByText('Joseph Bello')).toBeInTheDocument()
    const box = screen.getByRole('combobox', { name: 'Add co-writer' })
    fireEvent.change(box, { target: { value: 'zzz' } })
    await act(async () => { vi.advanceTimersByTime(300) })
    await act(async () => {})
    expect(screen.getByText('No CareFind member match “zzz”.')).toBeInTheDocument()
  })
})

describe('wallet in Yoruba', () => {
  function renderWallet() {
    return render(
      <QueryClientProvider client={new QueryClient()}>
        <LanguageProvider initial="yo">
          <MemoryRouter initialEntries={['/wallet']}><Wallet /></MemoryRouter>
        </LanguageProvider>
      </QueryClientProvider>
    )
  }

  it('translates the frame but keeps packages, prices and fees in English', () => {
    renderWallet()
    expect(screen.getByRole('heading', { level: 1, name: 'Àpamọ́wọ́ mi' })).toBeInTheDocument()
    expect(screen.getByText('Iye tó kù')).toBeInTheDocument()
    const tabs = screen.getByRole('group', { name: 'Àwọn apá àpamọ́wọ́' })
    expect(within(tabs).getByRole('button', { name: 'Fi owó kún' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByText('Yan àpò kan')).toBeInTheDocument()
    const pkg = screen.getByRole('button', { name: /Starter/ })
    expect(pkg).toHaveAttribute('lang', 'en')
    expect(screen.getByText(/CareCoins: 1 coin =/)).toHaveAttribute('lang', 'en')
  })

  it('shows the empty history in Yoruba and the withdrawal section in English', () => {
    renderWallet()
    fireEvent.click(screen.getByRole('button', { name: 'Ìtàn' }))
    expect(screen.getByText('Kò sí ìdúnàádúrà síbẹ̀')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Gba owó jáde' }))
    expect(screen.getByText(/You need at least 5 CareCoins to withdraw/).closest('[lang]')).toHaveAttribute('lang', 'en')
  })
})
