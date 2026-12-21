// The Pages tab (PagesPanel) and the page-aware preview (PreviewSite): setting up pages, adding suggested and custom
// pages, reordering, renaming an address with a redirect, the home-page guard, draft status, section add / edit /
// reorder / duplicate / hide / remove, and the preview following links between pages, draft pages included.
import { describe, it, expect, afterEach } from 'vitest'
import { useState } from 'react'
import { mount, byRole, queryByRole, allByRole, byLabel, hasText, click, type } from '../../../test/dom'
import { normalizeContent, startPages } from '@care-ecosystem/shared-website'
import PagesPanel, { pageSlugProblem } from '../components/PagesPanel'
import { PreviewSite } from '../components/SitePreview'

const BASE = normalizeContent({ about: { headline: 'Care you trust', description: 'Since 1999' }, contact: { phone: '08030000001' } }, 'pharmacy')

let mounted
afterEach(async () => { await mounted?.unmount(); mounted = null; document.body.innerHTML = '' })

// A stateful host, as Website.jsx is: the panel edits the content it is given.
async function mountPanel(initial = BASE, extra = {}) {
  const seen = { content: initial, previews: [] }
  function Host() {
    const [content, setContent] = useState(initial)
    return <PagesPanel content={content} onContent={(c) => { seen.content = c; setContent(c) }} categories={['Wellness', 'Medicine']} upload={async () => 'https://cdn.example/x.png'} onPreview={(p) => seen.previews.push(p)} {...extra} />
  }
  mounted = await mount(<Host />)
  return { host: mounted.host, seen }
}

const pageButtons = (host) => allByRole(byRole(host, 'list', 'Website pages'), 'button').filter((b) => !b.getAttribute('aria-label'))

describe('pages', () => {
  it('a one-page website is offered pages, keeping its home page', async () => {
    const { host, seen } = await mountPanel()
    expect(hasText(host, 'Your website is one page')).toBe(true)
    await click(byRole(host, 'button', 'Set up pages'))
    expect(seen.content.pages.map((p) => p.slug)).toEqual(['home', 'about', 'contact'])
    expect(seen.content.pages[0].sections.map((s) => s.type)).toEqual(['template_home'])
    expect(pageButtons(host).map((b) => b.textContent)).toEqual([expect.stringMatching(/^Home/), expect.stringMatching(/^About us/), expect.stringMatching(/^Contact us/)])
  })

  it('adds a suggested page once, and a custom page with a unique address', async () => {
    const { host, seen } = await mountPanel({ ...BASE, pages: startPages() })
    await click(byRole(host, 'button', /Frequently asked questions/))
    expect(seen.content.pages.at(-1).slug).toBe('faq')
    expect(queryByRole(host, 'button', /Frequently asked questions/)).toBeNull()
    await type(byLabel(host, 'Or a page of your own'), 'About')
    await click(byRole(host, 'button', 'Add page'))
    expect(seen.content.pages.at(-1)).toMatchObject({ title: 'About', slug: 'about-2', status: 'published' })
  })

  it('reorders pages with Move up / Move down (the menu order)', async () => {
    const { host, seen } = await mountPanel({ ...BASE, pages: startPages() })
    await click(byRole(host, 'button', 'Move Contact us up'))
    expect(seen.content.pages.map((p) => p.slug)).toEqual(['home', 'contact', 'about'])
    expect(byRole(host, 'button', 'Move Home up').disabled).toBe(true)
  })

  it('renaming a live page keeps a redirect from the old address; a reserved or taken address is refused', async () => {
    const { host, seen } = await mountPanel({ ...BASE, pages: startPages(), redirects: [] })
    await click(pageButtons(host)[1])
    const slug = byLabel(host, 'Page address')
    await type(slug, 'checkout')
    expect(hasText(host, 'used by the website itself')).toBe(true)
    expect(byRole(host, 'button', 'Use this address').disabled).toBe(true)
    await type(slug, 'contact')
    expect(hasText(host, '“Contact us” already uses /contact.')).toBe(true)
    await type(slug, 'our-story')
    await click(byRole(host, 'button', 'Use this address'))
    expect(seen.content.pages[1].slug).toBe('our-story')
    expect(seen.content.redirects).toEqual([{ from: 'about', to: 'our-story' }])
  })

  it('the home page cannot be deleted; another page can, after confirming', async () => {
    const { host, seen } = await mountPanel({ ...BASE, pages: startPages() })
    await click(byRole(host, 'button', 'Delete page'))
    expect(byRole(host, 'alert').textContent).toMatch(/Make another page the home page before deleting it/)
    expect(seen.content.pages).toHaveLength(3)
    await click(pageButtons(host)[2])
    await click(byRole(host, 'button', 'Delete page'))
    const dialog = document.querySelector('[role="dialog"]')
    await click(byRole(dialog, 'button', 'Delete page'))
    expect(seen.content.pages.map((p) => p.slug)).toEqual(['home', 'about'])
  })

  it('makes another page the home page and keeps it live; a page can be a draft', async () => {
    const { host, seen } = await mountPanel({ ...BASE, pages: startPages() })
    await click(pageButtons(host)[1])
    await type(byLabel(host, 'Status'), 'draft')
    expect(seen.content.pages[1].status).toBe('draft')
    await click(byRole(host, 'button', 'Make home page'))
    expect(seen.content.pages.map((p) => [p.slug, p.isHome, p.status])).toEqual([['home', false, 'published'], ['about', true, 'published'], ['contact', false, 'published']])
  })

  it('previews the selected page', async () => {
    const { host, seen } = await mountPanel({ ...BASE, pages: startPages() })
    await click(pageButtons(host)[2])
    await click(byRole(host, 'button', 'Preview this page'))
    expect(seen.previews).toEqual(['/contact'])
  })
})

describe('sections', () => {
  const page = (seen) => seen.content.pages[1]

  it('adds, edits, reorders, duplicates, hides and removes sections', async () => {
    const { host, seen } = await mountPanel({ ...BASE, pages: startPages() })
    await click(pageButtons(host)[1])
    const start = page(seen).sections.map((s) => s.type)
    expect(start).toEqual(['about', 'features', 'testimonials'])

    await type(byLabel(host, 'Add a section'), 'cta')
    await click(byRole(host, 'button', 'Add section'))
    expect(page(seen).sections.map((s) => s.type)).toEqual([...start, 'cta'])
    // the new section opens for editing
    await type(byLabel(host, 'Button text'), 'Order now')
    await type(byLabel(host, 'Button destination'), 'javascript:alert(1)')
    expect(hasText(host, 'Use a page on your site (/about), an https:// link, tel: or mailto:.')).toBe(true)
    await type(byLabel(host, 'Button destination'), '/shop')
    expect(page(seen).sections[3].props).toMatchObject({ buttonLabel: 'Order now', buttonHref: '/shop' })

    await click(byRole(host, 'button', 'Move section 4 up'))
    expect(page(seen).sections.map((s) => s.type)).toEqual(['about', 'features', 'cta', 'testimonials'])
    await click(byRole(host, 'button', 'Duplicate section 3'))
    expect(page(seen).sections.map((s) => s.type)).toEqual(['about', 'features', 'cta', 'cta', 'testimonials'])
    expect(new Set(page(seen).sections.map((s) => s.id)).size).toBe(5)
    await click(byRole(host, 'button', 'Hide section 1'))
    expect(page(seen).sections[0].hidden).toBe(true)
    expect(byRole(host, 'button', 'Show section 1').getAttribute('aria-pressed')).toBe('true')
    await click(byRole(host, 'button', 'Remove section 4'))
    expect(page(seen).sections.map((s) => s.type)).toEqual(['about', 'features', 'cta', 'testimonials'])
  })

  it('a product grid offers the website’s own categories', async () => {
    const { host } = await mountPanel({ ...BASE, pages: startPages() })
    await type(byLabel(host, 'Add a section'), 'product_grid')
    await click(byRole(host, 'button', 'Add section'))
    const options = [...byLabel(host, 'Category (leave empty for all)').options].map((o) => o.textContent)
    expect(options).toEqual(['All categories', 'Wellness', 'Medicine'])
  })

  it('pageSlugProblem mirrors the database rules', () => {
    const pages = startPages()
    expect(pageSlugProblem('shop', pages, 'x')).toMatch(/used by the website itself/)
    expect(pageSlugProblem('About', pages, 'x')).toMatch(/lowercase/)
    expect(pageSlugProblem('about', pages, 'x')).toMatch(/already uses/)
    expect(pageSlugProblem('about', pages, pages[1].id)).toBe('')
  })
})

describe('the preview follows the site', () => {
  const rows = [
    { listing_id: '11111111-1111-4111-8111-111111111111', name: 'Vitamin C', category: 'Wellness', price_kobo: 150000, availability: 'in_stock', max_order_qty: 5, images: [] },
    { listing_id: '22222222-2222-4222-8222-222222222222', name: 'Paracetamol', category: 'Medicine', price_kobo: 50000, availability: 'in_stock', max_order_qty: 5, images: [] },
  ]
  async function mountPreview(content, start = '/') {
    const seen = { path: start }
    function Host() {
      const [path, setPath] = useState(start)
      return <PreviewSite template='pharmacy' content={content} business={{ name: 'Kemi Pharmacy' }} rows={rows} catalogue={{ items: rows, categories: [], total: 2 }} path={path} onPath={(p) => { seen.path = p; setPath(p) }} />
    }
    mounted = await mount(<Host />)
    return { host: mounted.host, seen }
  }

  it('navigates between pages, shows draft pages, the shop and its filters', async () => {
    const pages = startPages()
    pages[2] = { ...pages[2], status: 'draft' }
    const { host, seen } = await mountPreview({ ...BASE, pages })
    const nav = host.querySelector('nav[aria-label="Site"]')
    expect(allByRole(nav, 'link').map((a) => a.textContent)).toEqual(['Home', 'Shop', 'About us'])
    await click(byRole(nav, 'link', 'About us'))
    expect(seen.path).toBe('/about')
    expect(byRole(host, 'heading', 'About us', { level: 1 })).toBeTruthy()
    await click(byRole(nav, 'link', 'Shop'))
    expect(hasText(host, '2 products')).toBe(true)
    await click(byRole(host, 'radio', 'Wellness'))
    expect(seen.path).toBe('/shop?category=Wellness')
    expect(hasText(host, '1 product')).toBe(true)
  })

  it('a draft page opens in the preview by its address', async () => {
    const pages = startPages()
    pages[2] = { ...pages[2], status: 'draft' }
    const { host } = await mountPreview({ ...BASE, pages }, '/contact')
    expect(byRole(host, 'heading', 'Contact us', { level: 1 })).toBeTruthy()
  })
})
