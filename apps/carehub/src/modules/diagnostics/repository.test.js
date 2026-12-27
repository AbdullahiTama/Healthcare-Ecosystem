// The diagnostics repository before and after carehub_20270438: what the database does not have yet is reported as missing, so
// the screens keep working and never offer a field that would not be kept; any other failure is not hidden.
import { describe, it, expect, vi } from 'vitest'
vi.mock('../../services/supabase', () => ({ sbFetch: vi.fn(), sbUpload: vi.fn(), sbSignUrl: vi.fn() }))
import { createDiagnosticsRepository } from './repository'

const failing = (message) => createDiagnosticsRepository(vi.fn(async () => { throw new Error(message) }))
const NO_FUNCTION = 'Supabase error (404): Could not find the function public.diagnostic_lab_queue in the schema cache'

describe('diagnostics repository', () => {
  it('reports what is missing', async () => {
    expect(await failing('Supabase error (400): column diagnostic_services.equipment_ids does not exist').hasDetails('b')).toBe(false)
    expect(await failing(NO_FUNCTION).labQueue({ businessId: 'b', view: 'pending' })).toBeNull()
    expect(await failing(NO_FUNCTION).files('lab', 'i')).toBeNull()
  })
  it('does not hide another failure', async () => {
    for (const call of [(r) => r.hasDetails('b'), (r) => r.labQueue({ businessId: 'b', view: 'pending' }), (r) => r.files('lab', 'i')]) await expect(call(failing('Failed to fetch'))).rejects.toThrow('Failed to fetch')
  })
  it('keeps the examination\'s own functions for its files, so they work before the update', async () => {
    const request = vi.fn(async () => ({ id: 'f', path: 'p' })); const upload = vi.fn()
    const r = createDiagnosticsRepository(request, { upload, sign: vi.fn() })
    await r.addFile('imaging', 'x', { name: 'a.png', size: 9 }, 'image/png')
    await r.addFile('lab', 'i', { name: 'a.pdf', size: 9 }, 'application/pdf')
    expect(request.mock.calls.map(([p]) => p)).toEqual(['rpc/imaging_file_slot', 'rpc/imaging_file_finish', 'rpc/diagnostic_file_slot', 'rpc/imaging_file_finish'])
    expect(upload).toHaveBeenCalledTimes(2)
  })
})
