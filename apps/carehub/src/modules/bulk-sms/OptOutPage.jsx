// The page behind the link in a marketing message (/o/<token>). No sign-in: the token in the customer's own message is the proof, and
// it can only stop messages, never start them. Opening the page changes nothing, so a link preview cannot opt anyone out.
import { useCallback, useEffect, useState } from 'react'
import { useParams } from 'react-router-dom'
import { theme } from '../../styles/theme'
import { Button, Card, ErrorState, Loading, Logo } from '../../components/ui'

async function askServer(token, scope) {
  const r = await fetch('/api/sms', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'opt_out', token, scope }) })
  if (!r.ok) throw new Error('This did not work. Please try again.')
  return r.json()
}

export default function OptOutPage({ ask = askServer }) {
  const { token } = useParams()
  const [state, setState] = useState({ status: 'loading' })
  const run = useCallback(async (scope) => {
    setState((s) => ({ ...s, status: scope ? 'saving' : 'loading' }))
    try { const data = await ask(token, scope); setState({ status: 'ready', data, saved: !!scope }) } catch (e) { setState({ status: 'error', message: e.message, scope }) }
  }, [ask, token])
  useEffect(() => { document.title = 'Stop messages'; run() }, [run])
  const d = state.data, all = d?.opted_out?.includes('all'), marketing = all || d?.opted_out?.includes('marketing')
  return (
    <main style={{ minHeight: '100vh', background: theme.gray50, display: 'flex', justifyContent: 'center', padding: '40px 16px' }}>
      <Card style={{ width: '100%', maxWidth: 440, padding: 24, alignSelf: 'flex-start' }}>
        <Logo size={32} />
        {state.status === 'loading' && <Loading text='Loading…' />}
        {state.status === 'error' && <ErrorState message={state.message} onRetry={() => run(state.scope)} />}
        {d && !d.found && <><h1 style={{ fontSize: 20 }}>This link is not valid</h1><p>Check that you opened the whole link from your message. You can also ask the business to stop messaging you.</p></>}
        {d?.found && (
          <>
            <h1 style={{ fontSize: 20, color: theme.navy }}>Messages from {d.business}</h1>
            <p style={{ fontSize: 14, lineHeight: 1.6 }}>For the number {d.phone}.</p>
            {marketing && <p role='status' style={{ background: theme.successBg, padding: 12, borderRadius: theme.radius.md, fontSize: 14 }}>{all ? `${d.business} can no longer send you messages through CareHub.` : `You will not receive marketing messages from ${d.business}.`}</p>}
            <div style={{ display: 'grid', gap: 10, marginTop: 16 }}>
              {!marketing && <Button variant='primary' size='md' disabled={state.status === 'saving'} onClick={() => run('marketing')}>Stop marketing messages</Button>}
              {!all && <Button variant='ghost' size='md' disabled={state.status === 'saving'} onClick={() => run('all')}>Stop all messages</Button>}
            </div>
            {!all && <p style={{ fontSize: 12.5, color: theme.gray600, lineHeight: 1.6 }}>Stopping all messages includes appointment reminders. This applies to {d.business} only. To stop marketing from every company, text STOP to 2442 from your phone.</p>}
          </>
        )}
      </Card>
    </main>
  )
}
