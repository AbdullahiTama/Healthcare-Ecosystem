// GET /healthz for the host's health check. Counts and reasons only: it needs no sign-in, so it says nothing about a case.
import { createServer } from 'node:http'

export function startHealthServer({ port, worker, log }) {
  const server = createServer((req, res) => {
    if (req.method !== 'GET' || req.url !== '/healthz') { res.writeHead(404).end(); return }
    const ok = worker.healthy()
    const { busy, stopping, blockedBy, queue, lastGoodLookAt } = worker.state
    res.writeHead(ok ? 200 : 503, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
    res.end(JSON.stringify({ ok, busy, stopping, blockedBy, queue, lastGoodLookAt: lastGoodLookAt && new Date(lastGoodLookAt).toISOString() }))
  })
  server.on('error', (e) => log.error({ err: e }, 'health check server'))
  return new Promise((resolve) => server.listen(port, () => resolve(server)))
}
