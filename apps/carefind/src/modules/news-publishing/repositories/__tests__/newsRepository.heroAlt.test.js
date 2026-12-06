import { describe, it, expect, vi, afterEach } from 'vitest'
import { createNewsRepository } from '../newsRepository.js'

// Phase 6 (A89): the writer's functions send the main image's description, and keep working before
// carefind_20270308_news_hero_alt is applied (PostgREST then cannot find a function taking it: PGRST202).
const NOT_FOUND = { code: 'PGRST202', message: 'Could not find the function public.submit_news(p_body, ..., p_hero_image_alt) in the schema cache' }
const HERO = 'https://x.supabase.co/storage/v1/object/public/news-images/u1/1733330000000-ab12cd.jpg'

function rpcClient(answer) {
  return { rpc: vi.fn((fn, params) => Promise.resolve(answer(fn, params))) }
}
const story = { headline: 'Clinic opens', subtitle: null, body: '[]', heroImageUrl: HERO, contactPhone: '0801', contactEmail: 'a@b.c', contributors: [] }
const edit = { ...story, id: 'n1', expectedVersion: 3 }

afterEach(() => vi.restoreAllMocks())

describe.each([
  ['submitArticle', 'submit_news', story],
  ['updateMyArticle', 'update_my_news', edit],
])('%s', (method, fn, input) => {
  it('sends the description as p_hero_image_alt', async () => {
    const client = rpcClient(() => ({ data: { id: 'n1' }, error: null }))
    await createNewsRepository({ client })[method]({ ...input, heroImageAlt: 'A nurse at a clinic' })
    expect(client.rpc).toHaveBeenCalledTimes(1)
    expect(client.rpc.mock.calls[0][0]).toBe(fn)
    expect(client.rpc.mock.calls[0][1]).toMatchObject({ p_hero_image_url: HERO, p_hero_image_alt: 'A nurse at a clinic' })
  })

  it('without a description (no main image), the argument is left out, so the call works on either database', async () => {
    const client = rpcClient(() => ({ data: { id: 'n1' }, error: null }))
    for (const heroImageAlt of [undefined, null, '', '   ']) {
      await createNewsRepository({ client })[method]({ ...input, heroImageUrl: null, heroImageAlt })
    }
    expect(client.rpc).toHaveBeenCalledTimes(4)
    for (const [, params] of client.rpc.mock.calls) expect(params).not.toHaveProperty('p_hero_image_alt')
  })

  it('before the migration (PGRST202), saves again without the description and says so in the log', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const client = rpcClient((_, params) => ('p_hero_image_alt' in params ? { data: null, error: NOT_FOUND } : { data: { id: 'n1' }, error: null }))
    expect(await createNewsRepository({ client })[method]({ ...input, heroImageAlt: 'A nurse' })).toEqual({ id: 'n1' })
    expect(client.rpc).toHaveBeenCalledTimes(2)
    expect(client.rpc.mock.calls[1][1]).not.toHaveProperty('p_hero_image_alt')
    expect(client.rpc.mock.calls[1][1]).toMatchObject({ p_hero_image_url: HERO })
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('carefind_20270308 not applied'))
  })

  it('any other refusal (the database\'s own rule) is thrown, never retried without the description', async () => {
    const rule = { code: 'P0001', message: 'Describe the main image for readers who cannot see it.' }
    const client = rpcClient(() => ({ data: null, error: rule }))
    await expect(createNewsRepository({ client })[method]({ ...input, heroImageAlt: 'x' })).rejects.toBe(rule)
    expect(client.rpc).toHaveBeenCalledTimes(1)
  })
})
