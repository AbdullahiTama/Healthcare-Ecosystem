import { describe, it, expect, vi, afterEach } from 'vitest'
import { createRoot } from 'react-dom/client'
import { act } from 'react'
import { evidencePath, newEvidencePath } from './evidence'
import { createAdrReportRepository } from './repositories'
import EvidenceFile from './EvidenceFile'

globalThis.IS_REACT_ACT_ENVIRONMENT = true
const ID = '11111111-1111-4111-8111-111111111111'
const OLD = 'https://x.supabase.co/storage/v1/object/public/adr-evidence/'

describe('evidence names', () => {
  it('understands names and old public addresses, and nothing else', () => {
    expect(evidencePath(`reports/${ID}/a.png`)).toBe(`reports/${ID}/a.png`)
    expect(evidencePath(`${OLD}adr-evidence%2F1-a.png`)).toBe('adr-evidence/1-a.png')
    expect(evidencePath(`${OLD}adr-hospital/1-a.png`)).toBe('adr-hospital/1-a.png')
    for (const v of [null, '', 'javascript:alert(1)', 'https://cdn.example/photo.jpg', `${ID}/${ID}/1.png`, `${OLD}%E0%A4%A`, `reports/${ID}/../x`]) expect(evidencePath(v), String(v)).toBeNull()
  })
  it('never lets the file name shape the path', () => {
    expect(newEvidencePath(ID, { name: 'x.png/../../y' }, 'n')).toBe(`reports/${ID}/n.jpg`)
    expect(newEvidencePath(ID, { name: 'Ada Obi rash.JPEG' }, 'n')).toBe(`reports/${ID}/n.jpeg`)
  })
  it('signs the name for an hour, and refuses what is not ours', async () => {
    const signUrl = vi.fn(async () => 'https://signed')
    const repo = createAdrReportRepository({ request: vi.fn(), upload: vi.fn(), signUrl })
    expect(await repo.signEvidence(`${OLD}adr-evidence%2F1-a.png`)).toBe('https://signed')
    expect(signUrl).toHaveBeenCalledWith('adr-evidence', 'adr-evidence/1-a.png', 3600)
    await expect(repo.signEvidence('https://cdn.example/a.jpg')).rejects.toThrow()
    expect(signUrl).toHaveBeenCalledTimes(1)
  })
})

describe('EvidenceFile', () => {
  let root, host
  const render = async (el) => {
    host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host)
    await act(async () => root.render(el)); await act(async () => {})
  }
  afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.useRealTimers() })

  it('shows the photo through the signed link, never the stored address', async () => {
    await render(<EvidenceFile photo value={`${OLD}adr-evidence%2F1-a.png`} label="Rash" repository={{ signEvidence: async () => 'https://signed/1' }} />)
    expect(host.querySelector('img').getAttribute('src')).toBe('https://signed/1')
    expect(host.querySelector('img').alt).toBe('Rash')
    expect(host.innerHTML).not.toContain('object/public')
  })
  it('says when a file cannot be opened, and tries again', async () => {
    const signEvidence = vi.fn().mockRejectedValueOnce(new Error('403')).mockResolvedValue('https://signed/2')
    await render(<EvidenceFile value="adr-evidence/1.png" repository={{ signEvidence }}>View</EvidenceFile>)
    expect(host.querySelector('[role=alert]').textContent).toContain('could not be opened')
    await act(async () => host.querySelector('button').click()); await act(async () => {})
    expect(host.querySelector('a').getAttribute('href')).toBe('https://signed/2')
  })
  it('renews the link before it expires', async () => {
    vi.useFakeTimers()
    let n = 0
    await render(<EvidenceFile value="adr-evidence/1.png" repository={{ signEvidence: async () => `https://signed/${++n}` }}>View</EvidenceFile>)
    await act(async () => { await vi.advanceTimersByTimeAsync(3300 * 1000) })
    expect(host.querySelector('a').getAttribute('href')).toBe('https://signed/2')
  })
})
