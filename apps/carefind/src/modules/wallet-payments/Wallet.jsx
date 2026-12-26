import { useCallback, useEffect, useMemo, useState, useRef, useSyncExternalStore } from 'react'
import { Link, useSearchParams, useNavigate } from 'react-router-dom'
import { supabase } from '../../config/supabaseClient.js'
import { walletRepository } from './repositories/index.js'
import { useAuth } from '../../providers/AuthContext.jsx'
import { useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, Banknote, Coins, Gift, Landmark, Lock, RotateCcw, Wallet as WalletIcon } from 'lucide-react'
import { theme } from '../../styles/theme.js'
import { useBreakpoint } from '../../hooks/useBreakpoint.js'
import { useHeaderIdentity } from '../../hooks/useHeaderIdentity.js'
import AppShell from '../../components/layout/AppShell.jsx'
import BottomNav from '../../components/BottomNav.jsx'
import { Inp, Toast, useToast, CardSkeleton } from '../../components/ui/index.jsx'
import WithdrawalPinModal from './WithdrawalPinModal.jsx'
import WithdrawalOtpField, { clearWithdrawalOtpMeta } from './WithdrawalOtpField.jsx'
import PayoutAccountsPanel from './PayoutAccountsPanel.jsx'
import BankPicker from './BankPicker.jsx'
import { createPayoutManager, rankBanks } from '@care-ecosystem/shared-payout-ui'
import { useWalletData, useTransactions, useBanks, keys } from '../../hooks/queries.js'
import { useT, useText } from '../../i18n/LanguageContext.jsx'

// Language: the wallet's frame (heading, tabs, the sign-in prompt, the history list's loading and empty states) comes
// from the i18n catalogue. Everything about money stays in English (lang="en") until a named reviewer has checked a
// translation: the coin value, packages and fees, transaction lines, the whole withdrawal flow, and payment messages.

// Display-only fallbacks. The AUTHORITATIVE coin value and withdrawal fee live in financial_config and are fetched
// from the server (`/api/initiate-payment { quote: true }`); these are only what the screen shows in the moment before
// that reply lands, and if it never does. The server always decides the amount actually paid.
const FALLBACK_WITHDRAWAL_FEE_RATE = 0.2

const WITHDRAWAL_ERRORS = {
  not_logged_in: 'Please log in again.',
  below_minimum: 'Minimum withdrawal is 5 CareCoins.',
  missing_bank_details: 'Please fill in all bank details.',
  insufficient: "You don't have enough CareCoins for that amount.",
  // The PLATFORM could not fund the payout. Said as such, so a user never reads a provider-side shortfall as their own
  // wallet being short. Not a claim that their coins are gone: the server refunds and says so separately.
  provider_balance_low: 'We are temporarily unable to send payouts, so this withdrawal did not go through. Your CareCoins are safe. Please try again shortly.',
  provider_balance_check_failed: 'We could not reach the payment provider to send this withdrawal. Your CareCoins are safe. Please try again shortly.',
  transfer_refused: 'The payment provider declined this payout. Your CareCoins have been returned to your balance. Please try again shortly.',
  transfer_pending: 'We are still checking this withdrawal. If it did not go through, your balance is corrected automatically.',
}

const FALLBACK_COIN_VALUE_NAIRA = 200
const TOPUP_PACKAGES = [
  { coins: 1, naira: 200, label: 'Starter' },
  { coins: 5, naira: 950, label: 'Popular', savings: 50 },
  { coins: 15, naira: 2700, label: 'Value', savings: 300 },
  { coins: 50, naira: 8500, label: 'Pro', savings: 1500 },
]

function Wallet() {
  const { user, loading: authLoading } = useAuth()
  const navigate = useNavigate()
  const { isMobile } = useBreakpoint()
  const tr = useT()
  const tx_ = useText()
  const { myUsername, myAvatar, unreadNotifs } = useHeaderIdentity(user)
  const { msg: toastMsg, type: toastType, actionLabel: toastActionLabel, onAction: toastOnAction, show: showToast } = useToast()
  const qc = useQueryClient()

  // ── React Query data ──────────────────────────────────────────────────────
  const { data: wallet, isLoading: walletLoading } = useWalletData(user?.id)
  const { data: transactions = [], isLoading: txLoading } = useTransactions(user?.id)
  const { data: rawBanks = [], isLoading: banksLoading, isError: banksError, refetch: refetchBanks } = useBanks()
  // Popular banks first (Access, GTBank, UBA, Zenith, Sterling, Jaiz, OPay, PalmPay, Moniepoint...), then A-Z.
  const banks = useMemo(() => rankBanks(rawBanks), [rawBanks])
  const banksStatus = banksLoading ? 'loading' : banksError ? 'error' : 'ready'

  // ── Form / UI state ────────────────────────────────────────────────────────
  const [tab, setTab] = useState('wallet')
  const [searchParams] = useSearchParams()
  const [wdAmount, setWdAmount] = useState('')
  const [wdBankCode, setWdBankCode] = useState('')
  const [wdBankName, setWdBankName] = useState('')
  const [wdAccountNumber, setWdAccountNumber] = useState('')
  const [wdAccountName, setWdAccountName] = useState('')
  const [wdPin, setWdPin] = useState('')
  const [wdOtp, setWdOtp] = useState('')
  // Saved, identity-verified payout accounts (the safe way to say where the money goes).
  const payouts = useMemo(() => createPayoutManager({ getToken: async () => (await supabase.auth.getSession()).data.session?.access_token }), [])
  const payoutState = useSyncExternalStore(payouts.subscribe, payouts.getState)
  const [selectedAccountId, setSelectedAccountId] = useState('')
  const [useTyped, setUseTyped] = useState(false)
  const [wdSubmitting, setWdSubmitting] = useState(false)
  // The processing fee rate on top-ups, as the server reports it (null until known; the server still decides the charge).
  const [topupFeeRate, setTopupFeeRate] = useState(null)
  // The withdrawal estimate's inputs, as the server reports them (null until known; the server still decides the payout).
  const [withdrawalFeeRate, setWithdrawalFeeRate] = useState(null)
  const [coinValueNaira, setCoinValueNaira] = useState(null)
  // Resolved once here so the payout estimate below is a pure function of the amount, and so it can never drift from
  // the constants the server actually priced with.
  const feeRate = withdrawalFeeRate ?? FALLBACK_WITHDRAWAL_FEE_RATE
  const coinValue = coinValueNaira ?? FALLBACK_COIN_VALUE_NAIRA
  const [wdAccountResolving, setWdAccountResolving] = useState(false)
  const [wdAccountResolved, setWdAccountResolved] = useState(false)
  const [pinModalOpen, setPinModalOpen] = useState(false)
  // A withdrawal draft the server still holds, whose amount/destination this form must be
  // rebuilt to. Set by WithdrawalOtpField when it resumes a code after a reload or a return
  // from the mail app. The PIN and the OTP are never restored - the user always retypes those.
  const [resumeAccountId, setResumeAccountId] = useState('')

  const applyResumedDraft = useCallback((draft) => {
    if (!draft) return
    if (draft.amount !== undefined && draft.amount !== null) setWdAmount(String(draft.amount))
    if (draft.destinationKind === 'saved' && draft.savedAccountId) {
      setResumeAccountId(draft.savedAccountId)
      setUseTyped(false)
    }
  }, [])

  // Handle return from Paystack redirect. The wallet is credited server-side
  // in /api/verify-payment, which asks Paystack to confirm the charge before
  // crediting anything — this used to trust whatever `coins`/`naira` numbers
  // were sitting in the URL, which meant anyone could hand-edit the address
  // bar to credit themselves for free. Only `reference` (an opaque lookup
  // key, not an amount) comes from the URL now.
  useEffect(() => {
    async function handlePaystackReturn() {
      const ref = searchParams.get('reference') || searchParams.get('trxref')
      if (!ref || !user) return

      const { data: { session } } = await supabase.auth.getSession()
      if (!session) return

      try {
        const response = await fetch('/api/verify-payment', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session.access_token}` },
          body: JSON.stringify({ reference: ref }),
        })
        const data = await response.json()
        window.history.replaceState({}, '', '/wallet')

        if (!response.ok) {
          showToast(`Could not confirm payment: ${data.error || 'unknown error'}`, { type: 'error' })
          return
        }
        if (data.alreadyProcessed) return

        qc.invalidateQueries({ queryKey: keys.walletData(user.id) })
        qc.invalidateQueries({ queryKey: keys.walletBalance(user.id) })
        qc.invalidateQueries({ queryKey: keys.transactions(user.id) })

        setTab('history')
        showToast(`${data.credited} CareCoin${data.credited > 1 ? 's' : ''} added! New balance: ${data.newBalance} coins`, { type: 'success' })
      } catch (err) {
        window.history.replaceState({}, '', '/wallet')
        showToast('Could not confirm payment. If you were charged, contact support with your reference.', { type: 'error' })
      }
    }
    if (!authLoading && user) handlePaystackReturn()
  }, [searchParams, user, authLoading])

  // Load identity + accounts the first time the Withdraw tab opens.
  useEffect(() => { if (tab === 'withdraw' && user) payouts.load() }, [tab, user, payouts])
  // Keep a valid account selected: prefer the one already chosen, else the default, else the first.
  useEffect(() => {
    const list = payoutState.accounts
    if (list.length === 0) { setSelectedAccountId(''); return }
    if (!list.some((a) => a.id === selectedAccountId)) setSelectedAccountId((list.find((a) => a.isDefault) || list[0]).id)
  }, [payoutState.accounts, selectedAccountId])
  const savedAccount = payoutState.accounts.find((a) => a.id === selectedAccountId) || null
  const typedMode = !savedAccount || useTyped
  const typedAllowed = !payoutState.required

  // Apply a resumed draft's saved destination once the account list actually contains it. Setting
  // selectedAccountId directly would be undone by the "keep a valid account selected" effect above,
  // which clears the id while the list is still loading.
  useEffect(() => {
    if (!resumeAccountId) return
    if (payoutState.accounts.some((a) => a.id === resumeAccountId)) {
      setSelectedAccountId(resumeAccountId)
      setUseTyped(false)
      setResumeAccountId('')
    }
  }, [resumeAccountId, payoutState.accounts])

  // Resolve account name when bank code and 10-digit account number are both set.
  const resolveTimer = useRef(null)
  useEffect(() => {
    if (resolveTimer.current) clearTimeout(resolveTimer.current)

    setWdAccountResolved(false)
    setWdAccountName('')

    if (!wdBankCode || !wdAccountNumber || wdAccountNumber.length !== 10) return

    resolveTimer.current = setTimeout(async () => {
      setWdAccountResolving(true)
      try {
        const { data: { session } } = await supabase.auth.getSession()
        const res = await fetch('/api/resolve-account', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...(session ? { Authorization: `Bearer ${session.access_token}` } : {}) },
          body: JSON.stringify({ bankCode: wdBankCode, accountNumber: wdAccountNumber }),
        })
        const data = await res.json()
        if (res.ok && data.accountName) {
          setWdAccountName(data.accountName)
          setWdAccountResolved(true)
        } else if (data.unsupportedBank) {
          setWdAccountResolved(false)
          showToast(data.error || 'This bank does not support automatic verification. Please enter your account name manually.', { type: 'warning' })
        } else {
          setWdAccountResolved(false)
          showToast(data.error || data.detail || 'Could not verify account name.', { type: 'error' })
        }
      } catch {
        setWdAccountResolved(false)
        showToast('Network error. Please check your connection.', { type: 'error' })
      } finally {
        setWdAccountResolving(false)
      }
    }, 500)

    return () => { if (resolveTimer.current) clearTimeout(resolveTimer.current) }
  }, [wdBankCode, wdAccountNumber])

  // Ask the server for the current top-up fee rate (nothing is created) so the price shown matches what is charged.
  useEffect(() => {
    if (!user || tab !== 'wallet') return undefined
    let cancelled = false
    ;(async () => {
      try {
        const { data: { session } } = await supabase.auth.getSession()
        if (!session) return
        const response = await fetch('/api/initiate-payment', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session.access_token}` },
          body: JSON.stringify({ quote: true }),
        })
        const data = await response.json().catch(() => ({}))
        if (cancelled) return
        if (typeof data.fee_rate === 'number' && data.fee_rate >= 0 && data.fee_rate <= 1) setTopupFeeRate(data.fee_rate)
        // The withdrawal estimate must come from the same commercial constants the server prices with. Hardcoding
        // them here meant an ops change to financial_config silently desynchronised what the user was promised from
        // what they were paid.
        if (typeof data.withdrawal_fee_rate === 'number' && data.withdrawal_fee_rate >= 0 && data.withdrawal_fee_rate < 1) {
          setWithdrawalFeeRate(data.withdrawal_fee_rate)
        }
        if (typeof data.coin_value_kobo === 'number' && Number.isFinite(data.coin_value_kobo) && data.coin_value_kobo > 0) {
          setCoinValueNaira(data.coin_value_kobo / 100)
        }
      } catch {
        // the fee line simply stays generic; the checkout page shows the exact total
      }
    })()
    return () => { cancelled = true }
  }, [user, tab])

  async function handleTopUp(pkg) {
    if (!user) return
    const { data: { session } } = await supabase.auth.getSession()
    if (!session) { showToast('Please log in again.', { type: 'error' }); return }

    try {
      const response = await fetch('/api/initiate-payment', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session.access_token}` },
        body: JSON.stringify({
          packageId: pkg.coins,
          callback_url: `${window.location.origin}/wallet`,
        }),
      })

      const data = await response.json()

      if (data.authorization_url) {
        window.location.href = data.authorization_url
      } else {
        showToast(`Payment error: ${data.error || 'Could not initialize payment'}`, { type: 'error' })
      }
    } catch (err) {
      showToast('Network error. Please check your connection and try again.', { type: 'error' })
    }
  }

  async function handleWithdraw(e) {
    e.preventDefault()
    if (Number(wdAmount) > (wallet?.balance || 0)) {
      showToast("You don't have enough CareCoins for that amount.", { type: 'error' })
      return
    }
    setWdSubmitting(true)

    try {
      const { data: { session } } = await supabase.auth.getSession()
      if (!session) { showToast('Please log in again.', { type: 'error' }); setWdSubmitting(false); return }

      const response = await fetch('/api/initiate-withdrawal', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session.access_token}` },
        body: JSON.stringify(typedMode
          ? { amount: wdAmount, bankCode: wdBankCode, bankName: wdBankName, accountNumber: wdAccountNumber, accountName: wdAccountName, pin: wdPin, otp: wdOtp }
          : { amount: wdAmount, payoutAccountId: savedAccount.id, pin: wdPin, otp: wdOtp }),
      })
      const data = await response.json()
      setWdSubmitting(false)

      if (!response.ok) {
        // The server's own sentence is authoritative and already says whether the shortfall was the CUSTOMER's or the
        // PLATFORM's. WITHDRAWAL_ERRORS only replaces the machine-readable codes with something a person can act on.
        const msg = WITHDRAWAL_ERRORS[data.code]
          || (data.error === 'insufficient' ? WITHDRAWAL_ERRORS.insufficient : data.error || 'Could not process withdrawal.')
        // A dead code stays dead: the server voided the draft, so the typed
        // value can never succeed — clear it and drop the resume countdown.
        if (data.code === 'otp_superseded' || data.code === 'draft_mismatch') {
          setWdOtp('')
          clearWithdrawalOtpMeta()
        }
        if (data.code === 'payout_account_required') {
          payouts.load()
          showToast(msg, { type: 'error' })
        } else if (data.error === 'Set a withdrawal PIN first') {
          showToast(msg, { type: 'error', actionLabel: 'Set PIN', onAction: () => setPinModalOpen(true) })
        } else {
          showToast(msg, { type: 'error' })
        }
        return
      }

      setWdAmount(''); setWdBankCode(''); setWdBankName(''); setWdAccountNumber(''); setWdAccountName(''); setWdPin(''); setWdOtp(''); setWdAccountResolved(false)
      clearWithdrawalOtpMeta()
      qc.invalidateQueries({ queryKey: keys.walletData(user.id) })
      qc.invalidateQueries({ queryKey: keys.walletBalance(user.id) })
      qc.invalidateQueries({ queryKey: keys.transactions(user.id) })
      setTab('history')
      showToast(`₦${data.payoutNaira.toLocaleString()} sent to your bank!`, { type: 'success' })
    } catch (err) {
      setWdSubmitting(false)
      showToast('Network error. Please check your connection and try again.', { type: 'error' })
    }
  }

  function timeAgo(dateStr) {
    const diff = Math.floor((Date.now() - new Date(dateStr)) / 1000)
    if (diff < 60) return 'just now'
    if (diff < 3600) return `${Math.floor(diff / 60)}m ago`
    if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`
    return `${Math.floor(diff / 86400)}d ago`
  }

  const TX_KIND = {
    topup:             { Icon: Coins,     tint: theme.success },
    gift_sent:         { Icon: Gift,      tint: theme.gray500 },
    gift_received:     { Icon: Banknote,  tint: theme.success },
    withdrawal:        { Icon: Landmark,  tint: theme.gray500 },
    withdrawal_refund: { Icon: RotateCcw, tint: theme.warning },
  }
  const txKind = (type) => TX_KIND[type] || { Icon: WalletIcon, tint: theme.gray500 }
  const isCredit = (type) => type === 'topup' || type === 'gift_received' || type === 'withdrawal_refund'

  if (authLoading || walletLoading) return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10, padding: 20, maxWidth: 520, margin: '0 auto' }}>
      <CardSkeleton />
      <CardSkeleton />
      <CardSkeleton />
    </div>
  )

  if (!user) {
    return (
      <div style={{ padding: 20, fontFamily: theme.fontFamily, maxWidth: 420, margin: '0 auto', textAlign: 'center' }}>
        <p style={{ color: theme.textMid }}>{tr('ui.wallet.signIn')}</p>
        <Link to="/login" style={{ color: theme.tealDeep, fontWeight: 700 }}>{tr('ui.login.logIn')}</Link>
      </div>
    )
  }

  const bodyContent = (
    <div style={isMobile
      ? { fontFamily: theme.fontFamily, maxWidth: 480, margin: '0 auto', paddingBottom: 'calc(90px + env(safe-area-inset-bottom))' }
      : { fontFamily: theme.fontFamily, maxWidth: 640, margin: '0 auto' }}>
      <Toast msg={toastMsg} type={toastType} actionLabel={toastActionLabel} onAction={toastOnAction} />
      <div style={{
        background: theme.navy, color: '#fff',
        ...(isMobile ? { padding: '22px 20px 30px 20px', borderRadius: '0 0 28px 28px' } : { padding: '24px 26px', borderRadius: theme.radius.xl, marginBottom: 20 }),
      }}>
        {isMobile && (
          <Link to="/profile" style={{ display: 'inline-flex', alignItems: 'center', gap: 5, color: 'rgba(255,255,255,0.7)', textDecoration: 'none', fontSize: 13, fontWeight: 700 }}>
            <ArrowLeft size={15} aria-hidden="true" /> {tr('ui.header.profile')}
          </Link>
        )}
        <h1 style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 21, fontWeight: 900, margin: isMobile ? '14px 0 4px 0' : '0 0 4px 0' }}>
          <WalletIcon size={21} aria-hidden="true" /> {tr('ui.wallet.title')}
        </h1>
        <p lang="en" style={{ fontSize: 13, color: 'rgba(255,255,255,0.65)', margin: '0 0 20px 0' }}>CareCoins: 1 coin = ₦{coinValue}</p>
        <div style={{ background: 'rgba(255,255,255,0.12)', borderRadius: 20, padding: 20, textAlign: 'center' }}>
          <p style={{ margin: '0 0 4px 0', fontSize: 13, color: 'rgba(255,255,255,0.6)', fontWeight: 700, textTransform: 'uppercase' }}>{tr('ui.wallet.balance')}</p>
          <p style={{ margin: '0 0 4px 0', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 10, fontSize: 42, fontWeight: 900 }}>
            <Coins size={30} aria-hidden="true" /> {wallet?.balance || 0}
          </p>
          <p style={{ margin: 0, fontSize: 13, color: 'rgba(255,255,255,0.6)' }}>
            ≈ ₦{((wallet?.balance || 0) * coinValue).toLocaleString()}
          </p>
        </div>
      </div>

      <div style={isMobile ? { padding: '20px 20px 0 20px' } : {}}>
        <div role="group" aria-label={tx_('ui.wallet.sections')} style={{ display: 'flex', gap: 8, marginBottom: 20 }}>
          {['wallet', 'history', 'withdraw'].map((t) => (
            <button key={t} onClick={() => setTab(t)} aria-pressed={tab === t} style={{
              flex: 1, padding: 9, borderRadius: 12, border: tab === t ? 'none' : `1px solid ${theme.border}`,
              background: tab === t ? theme.tealDeep : theme.bg,
              color: tab === t ? '#fff' : theme.textMid, fontWeight: 700, fontSize: 13,
            }}>
              {tr(`ui.wallet.tab.${t}`)}
            </button>
          ))}
        </div>

        {tab === 'wallet' && (
          <div style={isMobile ? { display: 'flex', flexDirection: 'column', gap: 10 } : { display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(300px, 1fr))', gap: 10 }}>
            <p style={{ fontSize: 11, fontWeight: 800, color: theme.tealDeep, textTransform: 'uppercase', letterSpacing: '0.05em', margin: '0 0 4px 0' }}>
              {tr('ui.wallet.choosePackage')}
            </p>
            {TOPUP_PACKAGES.map((pkg) => (
              <button
                key={pkg.coins}
                lang="en"
                onClick={() => handleTopUp(pkg)}
                style={{
                  border: `1px solid ${theme.border}`, borderRadius: 16, padding: '16px 14px',
                  background: theme.cardBg, boxShadow: '0 1px 4px rgba(0,0,0,0.05)',
                  display: 'flex', justifyContent: 'space-between', alignItems: 'center',
                  textAlign: 'left', width: '100%',
                }}
              >
                <div>
                  <p style={{ margin: '0 0 2px 0', fontWeight: 800, fontSize: 15, color: theme.navy }}>
                    <Coins size={15} color={theme.tealDeep} aria-hidden="true" style={{ verticalAlign: '-2px', marginRight: 7 }} />{pkg.coins} CareCoin{pkg.coins > 1 ? 's' : ''} · {pkg.label}
                  </p>
                  {pkg.savings && (
                    <p style={{ margin: 0, fontSize: 11, color: theme.success, fontWeight: 700 }}>Save ₦{pkg.savings.toLocaleString()}</p>
                  )}
                </div>
                <div style={{ textAlign: 'right' }}>
                  <p style={{ margin: 0, fontWeight: 900, fontSize: 17, color: theme.tealDeep }}>
                    ₦{pkg.naira.toLocaleString()}
                  </p>
                  {topupFeeRate !== null && topupFeeRate > 0 && (
                    <p style={{ margin: '2px 0 0 0', fontSize: 11, color: theme.textMid }}>
                      + ₦{(Math.round(pkg.naira * 100 * topupFeeRate) / 100).toLocaleString()} fee · pay ₦{((pkg.naira * 100 + Math.round(pkg.naira * 100 * topupFeeRate)) / 100).toLocaleString()}
                    </p>
                  )}
                </div>
              </button>
            ))}
            <p lang="en" style={{ fontSize: 11, color: theme.textLight, textAlign: 'center', marginTop: 4 }}>
              {topupFeeRate !== null && topupFeeRate > 0
                ? `A ${Math.round(topupFeeRate * 1000) / 10}% processing fee is added at checkout. Tapping a package will open Paystack to complete payment`
                : 'Tapping a package will open Paystack to complete payment'}
            </p>
          </div>
        )}

        {tab === 'history' && (
          <div style={isMobile ? { display: 'flex', flexDirection: 'column', gap: 10 } : { display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(300px, 1fr))', gap: 10 }}>
            {txLoading && (
              <div style={{ textAlign: 'center', padding: '30px 10px' }}>
                <p style={{ color: theme.textLight, fontSize: 13 }}>{tr('ui.wallet.loadingHistory')}</p>
              </div>
            )}
            {!txLoading && transactions.length === 0 && (
              <div style={{ textAlign: 'center', padding: '30px 10px' }}>
                <div style={{ display: 'flex', justifyContent: 'center', marginBottom: 12 }}>
                  <Coins size={40} color={theme.gray300} strokeWidth={1.5} aria-hidden="true" />
                </div>
                <p style={{ color: theme.gray500, fontSize: 13 }}>{tr('ui.wallet.noHistory')}</p>
              </div>
            )}
            {transactions.map((tx) => (
              <div key={tx.id} lang="en" style={{
                border: `1px solid ${theme.border}`, borderRadius: 14, padding: 12, background: theme.cardBg,
                display: 'flex', justifyContent: 'space-between', alignItems: 'center',
              }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                  {(() => {
                    const { Icon, tint } = txKind(tx.type)
                    return (
                      <span style={{
                        width: 36, height: 36, borderRadius: theme.radius.md, flexShrink: 0,
                        background: theme.gray50, color: tint,
                        display: 'flex', alignItems: 'center', justifyContent: 'center',
                      }}><Icon size={18} aria-hidden="true" /></span>
                    )
                  })()}
                  <div>
                    <p style={{ margin: '0 0 2px 0', fontSize: 13.5, fontWeight: 700, color: theme.navy, textTransform: 'capitalize' }}>
                      {tx.type.replace('_', ' ')}
                    </p>
                    <p style={{ margin: 0, fontSize: 11, color: theme.textLight }}>{timeAgo(tx.created_at)}</p>
                  </div>
                </div>
                <p style={{ margin: 0, fontWeight: 900, fontSize: 14, color: isCredit(tx.type) ? theme.success : theme.alert }}>
                  {isCredit(tx.type) ? '+' : '-'}{tx.amount} <Coins size={13} aria-label="CareCoins" style={{ verticalAlign: '-2px' }} />
                </p>
              </div>
            ))}
          </div>
        )}

        {tab === 'withdraw' && (
          <div lang="en" style={{ border: `1px solid ${theme.border}`, borderRadius: 16, padding: 16, background: theme.cardBg }}>
            <p style={{ fontSize: 13, color: theme.textMid, lineHeight: 1.6, margin: '0 0 12px 0' }}>
              Withdraw your earned CareCoins as naira to your bank account.
              Minimum: <strong>5 CareCoins (₦800 after 20% platform fee)</strong>.
            </p>
            <p style={{ fontSize: 13, color: theme.textMid, margin: '0 0 16px 0' }}>
              Your balance: <strong>{wallet?.balance || 0} CareCoins</strong>
            </p>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, marginBottom: 14, padding: '10px 12px', borderRadius: 12, background: theme.tealMist }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <Lock size={15} color={theme.tealDeep} aria-hidden="true" />
                <span style={{ fontSize: 12, fontWeight: 700, color: theme.tealDeep }}>Withdrawals need your PIN</span>
              </div>
              <button
                type="button"
                onClick={() => setPinModalOpen(true)}
                style={{
                  padding: '7px 12px', borderRadius: 10, border: `1px solid ${theme.tealDeep}`,
                  background: '#fff', color: theme.tealDeep, fontWeight: 800, fontSize: 12, cursor: 'pointer',
                  fontFamily: 'inherit',
                }}
              >
                Set or change PIN
              </button>
            </div>
            <PayoutAccountsPanel
              manager={payouts}
              selectedId={selectedAccountId}
              onSelect={(id) => { setSelectedAccountId(id); setUseTyped(false) }}
              banks={banks}
              banksStatus={banksStatus}
              onRetryBanks={refetchBanks}
              isMobile={isMobile}
              showSelfie
            />
            {(wallet?.balance || 0) >= 5 ? (
              <form onSubmit={handleWithdraw} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                <Inp
                  label="Amount to withdraw (CareCoins)"
                  type="number"
                  value={wdAmount}
                  onChange={(v) => { setWdAmount(v); if (v && Number(v) > (wallet?.balance || 0)) { showToast(`Amount exceeds your balance of ${wallet?.balance || 0} CareCoins`, { type: 'warning' }) } }}
                  placeholder={`5-${wallet.balance}`}
                  min={5}
                  max={wallet?.balance || 0}
                  required
                />
                {wdAmount && Number(wdAmount) > (wallet?.balance || 0) && (
                  <p style={{ margin: '-4px 0 0 0', fontSize: 12, color: theme.danger, fontWeight: 700 }}>
                    Amount exceeds your balance of {wallet?.balance || 0} CareCoins
                  </p>
                )}
                {Number(wdAmount) >= 5 && Number(wdAmount) <= (wallet?.balance || 0) && (
                  <p style={{ margin: '-4px 0 0 0', fontSize: 12, color: theme.textLight }}>
                    You'll receive ≈ ₦{Math.floor(wdAmount * coinValue * (1 - feeRate)).toLocaleString()} after the {Math.round(feeRate * 100)}% platform fee
                  </p>
                )}
                {savedAccount && (
                  <div style={{ fontSize: 12.5, color: theme.textMid, padding: '8px 12px', borderRadius: 12, background: theme.tealMist }}>
                    Paying to <strong>{savedAccount.bankName} ••••{savedAccount.accountLast4}</strong> in the name of {savedAccount.accountName}
                    {typedAllowed && (
                      <button type="button" onClick={() => setUseTyped((v) => !v)} style={{ marginLeft: 8, background: 'none', border: 'none', padding: 0, color: theme.tealDeep, fontWeight: 800, fontSize: 12, cursor: 'pointer', fontFamily: 'inherit' }}>
                        {useTyped ? 'Use saved account' : 'Use a different account'}
                      </button>
                    )}
                  </div>
                )}
                {!savedAccount && !typedAllowed && (
                  <p role="status" style={{ margin: 0, fontSize: 12.5, color: theme.danger, fontWeight: 700 }}>
                    Add and verify a payout account above before you can withdraw.
                  </p>
                )}
                {typedMode && typedAllowed && (
                  <>
                  <BankPicker
                    banks={banks}
                    status={banksStatus}
                    selectedCode={wdBankCode}
                    onSelect={(bank) => { setWdBankCode(bank ? bank.code : ''); setWdBankName(bank ? bank.name : '') }}
                    onRetry={refetchBanks}
                  />
                  <Inp label="Account number" value={wdAccountNumber} onChange={v => setWdAccountNumber(String(v || '').replace(/\D/g, '').slice(0, 10))} placeholder="10 digits" inputMode="numeric" pattern="[0-9]*" required />
                  <div>
                    <Inp
                      label={wdAccountResolving ? 'Account name (resolving…)' : 'Account name'}
                      value={wdAccountName}
                      onChange={setWdAccountName}
                      placeholder={wdAccountResolving ? 'Verifying account…' : 'Enter bank and account number first'}
                      readOnly={wdAccountResolved || wdAccountResolving}
                      required
                      style={wdAccountResolved ? { background: '#f0fdf4', borderColor: '#22c55e' } : undefined}
                    />
                    {wdAccountResolving && (
                      <span style={{ fontSize: 11, color: theme.textLight }}>Verifying account name with your bank…</span>
                    )}
                    {wdAccountResolved && wdAccountName && (
                      <span style={{ fontSize: 11, color: '#16a34a' }}>✓ Account name verified</span>
                    )}
                    {!wdAccountResolved && !wdAccountResolving && wdBankCode && wdAccountNumber.length === 10 && (
                      <span style={{ fontSize: 11, color: theme.warning }}>Automatic verification unavailable for this bank. Please enter your account name manually.</span>
                    )}
                  </div>
                  </>
                )}
                <Inp
                  label="Withdrawal PIN"
                  type="password"
                  inputMode="numeric"
                  pattern="[0-9]{4,6}"
                  maxLength={6}
                  value={wdPin}
                  onChange={setWdPin}
                  placeholder="4-6 digit PIN"
                  autoComplete="current-password"
                  required
                />
                <WithdrawalOtpField value={wdOtp} onChange={setWdOtp} disabled={wdSubmitting} onResume={applyResumedDraft}
                  amount={wdAmount === '' ? undefined : wdAmount}
                  payoutAccountId={typedMode ? undefined : savedAccount?.id}
                  bankCode={typedMode ? (wdBankCode || undefined) : undefined}
                  accountNumber={typedMode ? (wdAccountNumber || undefined) : undefined} />
                <button
                  type="submit"
                  disabled={wdSubmitting || !wdAmount || Number(wdAmount) < 5 || Number(wdAmount) > (wallet?.balance || 0) || !(typedMode ? (typedAllowed && wdBankCode && (wdAccountResolved || wdAccountName)) : savedAccount) || !wdPin || !/^\d{6}$/.test(wdOtp)}
                  style={{
                    width: '100%', padding: 13, background: theme.tealDeep, color: '#fff',
                    border: 'none', borderRadius: 14, fontWeight: 800, fontSize: 14,
                    opacity: (wdSubmitting || !wdAmount || Number(wdAmount) < 5 || Number(wdAmount) > (wallet?.balance || 0) || !(typedMode ? (typedAllowed && wdBankCode && (wdAccountResolved || wdAccountName)) : savedAccount) || !wdPin || !/^\d{6}$/.test(wdOtp)) ? 0.6 : 1,
                  }}
                >
                  {wdSubmitting ? 'Submitting…' : 'Request Withdrawal'}
                </button>
              </form>
            ) : (
              <p style={{ color: theme.textLight, fontSize: 13, textAlign: 'center' }}>
                You need at least 5 CareCoins to withdraw.
              </p>
            )}
            <p style={{ fontSize: 11, color: theme.textLight, marginTop: 10, textAlign: 'center' }}>
              Withdrawals processed within 1-3 business days
            </p>
          </div>
        )}
      </div>
      <WithdrawalPinModal
        show={pinModalOpen}
        onClose={() => setPinModalOpen(false)}
        onDone={() => { setPinModalOpen(false); showToast('Withdrawal PIN saved.', { type: 'success' }) }}
        isMobile={isMobile}
      />
      {isMobile && <BottomNav />}
    </div>
  )

  if (isMobile) return bodyContent

  return (
    <AppShell user={user} myUsername={myUsername} myAvatar={myAvatar} unreadNotifs={unreadNotifs}>
      {bodyContent}
    </AppShell>
  )
}

export default Wallet
