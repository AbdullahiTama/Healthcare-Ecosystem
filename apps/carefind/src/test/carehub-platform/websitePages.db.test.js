// @vitest-environment node
// carehub_20270413_website_pages on PGlite: the database refuses a broken or unsafe page structure whoever writes the
// draft (not only the editor), agrees with the editor's own model (startPages, renamePageSlug, …), and the public site
// never returns a draft page or a hidden section.
import { describe, it, expect, beforeAll, vi } from 'vitest'
import { startDatabase, migration, json, SHOP_SCHEMA, publicationModel, BIZ, OWNER } from './platformHarness.js'
import {
  startPages, customPage, newSection, renamePageSlug, SUGGESTED_PAGES, pagesProblems, normalizeContent, RESERVED_PAGE_SLUGS,
} from '@care-ecosystem/shared-website'

vi.setConfig({ testTimeout: 60000, hookTimeout: 120000 })

const BASE = {
  about: { headline: 'Your neighbourhood pharmacy', description: 'Open seven days.' },
  contact: { phone: '08030000001' },
}

let h
beforeAll(async () => {
  h = await startDatabase([
    SHOP_SCHEMA, ...publicationModel(),
    migration('carehub_20270335_business_websites.sql'),
    migration('carehub_20270413_website_pages.sql'),
  ])
  await h.as(OWNER, `select save_website_draft('${BIZ}', 'pharmacy', 'kemi-pharmacy', ${json(BASE)}, null)`)
  await h.as(OWNER, `select publish_website('${BIZ}', 1)`)
})

const save = (draft) => `select save_website_draft('${BIZ}', 'pharmacy', 'kemi-pharmacy', ${json(draft)}, null) r`
const publish = (rev) => `select publish_website('${BIZ}', ${rev})`
const publicContent = `select website_public_site('kemi-pharmacy') -> 'content' c`

function pagesWith(...extra) {
  const pages = startPages()
  return [...pages, ...extra]
}

describe('a site without pages (saved before pages existed)', () => {
  it('still saves, publishes and is served unchanged', async () => {
    const r = await h.scenario(OWNER, [save(BASE), publish(2)], [publicContent])
    expect(r.error).toBeUndefined()
    expect(r.seen[0][0].c).toEqual(BASE)
  })
})

describe('the editor model and the database agree', () => {
  it('the starter pages and every suggested page are accepted', async () => {
    const pages = pagesWith(...SUGGESTED_PAGES.filter((s) => !['about', 'contact'].includes(s.key)).map((s) => s.make()))
    expect(pagesProblems(normalizeContent({ ...BASE, pages }).pages)).toEqual([])
    const r = await h.scenario(OWNER, save({ ...BASE, pages }))
    expect(r.error).toBeUndefined()
  })

  it('a renamed published page keeps a redirect from its old address, and that is accepted', async () => {
    const pages = startPages()
    const about = pages.find((p) => p.slug === 'about')
    const content = renamePageSlug({ ...BASE, pages, redirects: [] }, about.id, 'our-story')
    expect(content.redirects).toEqual([{ from: 'about', to: 'our-story' }])
    expect((await h.scenario(OWNER, save(content))).error).toBeUndefined()
  })
})

describe('the database refuses a broken page structure', () => {
  const refused = async (pages, extra = {}) => (await h.scenario(OWNER, save({ ...BASE, pages, ...extra }))).error

  it('no home page, or two', async () => {
    const pages = startPages().map((p) => ({ ...p, isHome: false }))
    expect(await refused(pages)).toMatch(/exactly one home page/)
    expect(await refused(startPages().map((p) => ({ ...p, isHome: true })))).toMatch(/exactly one home page/)
  })

  it('a home page that is a draft', async () => {
    const pages = startPages().map((p) => (p.isHome ? { ...p, status: 'draft' } : p))
    expect(await refused(pages)).toMatch(/home page must be live/)
  })

  it('two pages with the same address', async () => {
    expect(await refused(pagesWith({ ...customPage('About again'), slug: 'about' }))).toMatch(/same address \/about/)
  })

  it('an address the site itself uses, for every reserved address', async () => {
    for (const slug of RESERVED_PAGE_SLUGS) {
      expect(await refused(pagesWith({ ...customPage('Clash'), slug }))).toMatch(/used by the website itself|lowercase letters/)
    }
  })

  it('an invalid address or a missing title', async () => {
    expect(await refused(pagesWith({ ...customPage('Bad'), slug: 'Bad Page' }))).toMatch(/lowercase letters/)
    expect(await refused(pagesWith({ ...customPage('Bad'), slug: '-x' }))).toMatch(/lowercase letters/)
    expect(await refused(pagesWith({ ...customPage('x'), title: '   ' }))).toMatch(/needs a title/)
  })

  it('more than 30 pages, or more than 30 sections on a page', async () => {
    const many = Array.from({ length: 29 }, (_, i) => ({ ...customPage(`Page ${i}`), slug: `page-${i}` }))
    expect(await refused(pagesWith(...many))).toMatch(/at most 30 pages/)
    const crowded = { ...customPage('Crowded'), sections: Array.from({ length: 31 }, () => newSection('text')) }
    expect(await refused(pagesWith(crowded))).toMatch(/more than 30 sections/)
  })

  it('a malformed section or redirect', async () => {
    expect(await refused(pagesWith({ ...customPage('S'), sections: [{ type: '<script>' }] }))).toMatch(/section is not valid/)
    expect(await refused(startPages(), { redirects: [{ from: 'a', to: 'a' }] })).toMatch(/redirects are not valid/)
    expect(await refused(startPages(), { redirects: [{ from: '../x', to: '' }] })).toMatch(/redirects are not valid/)
  })

  it('a script link anywhere in a page, even disguised with whitespace, case or control characters', async () => {
    for (const href of ['javascript:alert(1)', ' JavaScript:alert(1)', 'java\tscript:alert(1)', 'java\u0001script:x', 'java\nscript:x', 'data:text/html,<b>x</b>', 'vbscript:x']) {
      const cta = { ...customPage('Promo'), sections: [newSection('cta', { heading: 'Go', buttonLabel: 'Go', buttonHref: 'https://ok.example' })] }
      cta.sections[0].props.buttonHref = href
      expect(await refused(pagesWith(cta))).toMatch(/link that is not allowed/)
    }
    // ordinary links are fine
    const ok = { ...customPage('Promo'), sections: [newSection('cta', { heading: 'Go', buttonLabel: 'Go', buttonHref: 'https://ok.example/javascript:' })] }
    expect(await refused(pagesWith(ok))).toBeUndefined()
  })

  it('the check runs on any draft write, not only through save_website_draft', async () => {
    const bad = { ...BASE, pages: startPages().map((p) => ({ ...p, isHome: false })) }
    const r = await h.scenario(null, [`set local role postgres`, `update business_websites set draft = ${json(bad)}`])
    expect(r.error).toMatch(/exactly one home page/)
  })
})

describe('the public site shows published pages only', () => {
  it('drops draft pages and hidden sections on the server', async () => {
    const secret = { ...customPage('Coming soon'), status: 'draft', sections: [newSection('text', { heading: 'Secret launch', body: 'Not yet' })] }
    const pages = startPages()
    const about = pages.find((p) => p.slug === 'about')
    about.sections = [newSection('text', { heading: 'Visible' }), { ...newSection('text', { heading: 'Hidden note' }), hidden: true }]
    const r = await h.scenario(OWNER, [save({ ...BASE, pages: [...pages, secret] }), publish(2)], [publicContent])
    expect(r.error).toBeUndefined()
    const c = r.seen[0][0].c
    expect(c.pages.map((p) => p.slug)).toEqual(pages.map((p) => p.slug))
    expect(JSON.stringify(c)).not.toMatch(/Secret launch|Hidden note/)
    expect(c.pages.find((p) => p.slug === 'about').sections.map((s) => s.props.heading)).toEqual(['Visible'])
  })

  it('a draft page saved after publishing is not public until it is published, and then only once it is live', async () => {
    const draft = { ...customPage('Offers'), status: 'draft' }
    const r = await h.scenario(OWNER, [save({ ...BASE, pages: pagesWith(draft) }), publish(2)], [publicContent])
    expect(r.seen[0][0].c.pages.map((p) => p.slug)).not.toContain('offers')
    const live = await h.scenario(OWNER, [save({ ...BASE, pages: pagesWith({ ...draft, status: 'published' }) }), publish(2)], [publicContent])
    expect(live.seen[0][0].c.pages.map((p) => p.slug)).toContain('offers')
  })
})
