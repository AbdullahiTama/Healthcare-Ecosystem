// Real-browser responsive audit for business websites: every template design × every page kind × the nine widths the
// website builder supports, measured in Chromium (not reasoned about).
//
// For each combination it fails on:
//   * any visible element whose box extends past the viewport's left or right edge, unless it sits inside a container
//     that scrolls or clips horizontally on purpose (a category strip, a table wrapper);
//   * horizontal scrolling of the document;
//   * text (headings, paragraphs, labels, controls) touching the left or right edge of the screen: every page keeps
//     side padding, except inside elements that scroll or clip sideways on purpose;
//   * the header's contact action showing beside the menu button (it moves into the menu);
//   * a header control (link or button) shorter than 44px (touch target);
//   * below 900px: the menu button missing;
//   * from 900px: neither the full header navigation nor the menu button shown (the header switches to the menu
//     button where the links do not fit beside the business name), or the navigation shown but clipped;
//   * wherever the menu button shows: the menu not opening inside the screen, not taking focus or not closing on Escape.
// It writes screenshots for a sample to scripts/website-responsive/shots/ for a human to look at.
//
// Run: npx vite build --config scripts/website-responsive/vite.config.mjs && node scripts/audit-website-responsive.mjs
// Uses the Playwright and Chromium installed on the machine (require('playwright')); nothing is added to the app.
import { createRequire } from 'node:module'
import { mkdirSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { preview } from 'vite'

const require = createRequire(import.meta.url)
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright')
const here = path.dirname(fileURLToPath(import.meta.url))
const WIDTHS = [320, 360, 390, 430, 768, 1024, 1280, 1440, 1920]
const SHOT_WIDTHS = new Set([360, 768, 1440])
const SHOT_PAGES = new Set(['', 'everything', 'shop'])

const PROBE = () => {
  const vw = document.documentElement.clientWidth
  const clipsX = (el) => {
    for (let a = el.parentElement; a && a !== document.body; a = a.parentElement) {
      const o = getComputedStyle(a).overflowX
      if (o === 'auto' || o === 'scroll' || o === 'hidden') return a !== document.querySelector('.cw-root')
    }
    return false
  }
  const offenders = []
  for (const el of document.querySelectorAll('#root *')) {
    const r = el.getBoundingClientRect()
    if (r.width === 0 || r.height === 0) continue
    const st = getComputedStyle(el)
    if (st.position === 'fixed' || st.visibility === 'hidden' || el.closest('.cw-skip')) continue
    if ((r.right > vw + 1 || r.left < -1) && !clipsX(el)) {
      offenders.push(`${el.tagName.toLowerCase()}${el.className && typeof el.className === 'string' ? '.' + el.className.split(' ')[0] : ''} [${el.closest('[data-section]')?.dataset.section || 'chrome'}] ${Math.round(r.left)}..${Math.round(r.right)} "${(el.textContent || '').trim().slice(0, 40)}"`)
    }
  }
  const flush = []
  for (const el of document.querySelectorAll('.cw-root h1, .cw-root h2, .cw-root h3, .cw-root p, .cw-root label, .cw-root button, .cw-root input, .cw-root select, .cw-root a')) {
    const r = el.getBoundingClientRect()
    if (!r.width || !r.height || el.closest('.cw-skip, .cw-drawer, .cw-sheet') || clipsX(el)) continue
    if (r.left < 8 || r.right > vw - 8) flush.push(`${el.tagName.toLowerCase()} "${(el.textContent || el.value || '').trim().slice(0, 30)}" ${Math.round(r.left)}..${Math.round(r.right)}`)
  }
  const cta = document.querySelector('.cw-cta')
  const ctaShown = !!cta && getComputedStyle(cta).display !== 'none'
  const small = []
  for (const el of document.querySelectorAll('.cw-header a, .cw-header button')) {
    const r = el.getBoundingClientRect()
    if (r.width && r.height && getComputedStyle(el).display !== 'none' && r.height < 43.5) small.push(`${el.tagName.toLowerCase()} "${el.textContent.trim().slice(0, 30)}" ${Math.round(r.height)}px`)
  }
  const nav = document.querySelector('.cw-nav')
  const navShown = nav && getComputedStyle(nav).display !== 'none'
  const navClipped = navShown && [...nav.children].some((a) => { const r = a.getBoundingClientRect(); return r.right > nav.getBoundingClientRect().right + 1 || r.right > vw })
  const menuBtn = document.querySelector('.cw-menu-btn')
  return {
    vw, scroll: document.documentElement.scrollWidth > vw + 1, offenders: offenders.slice(0, 8), small, flush: flush.slice(0, 6), ctaShown,
    navShown, navClipped, menuShown: !!menuBtn && getComputedStyle(menuBtn).display !== 'none',
  }
}

const server = await preview({ configFile: path.join(here, 'website-responsive/vite.config.mjs'), preview: { port: 4319, strictPort: true }, logLevel: 'warn' })
const base = 'http://localhost:4319'
const browser = await chromium.launch()
const page = await browser.newPage({ deviceScaleFactor: 1 })
const errors = []
page.on('pageerror', (e) => errors.push(e.message))
// Product and section images: a local 4x3 PNG instead of the network, so images lay out as they do in production.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAQAAAADCAIAAAA7ljmRAAAAEklEQVR4nGP4z8AARAwM/xkYAEnwBf9EC8PbAAAAAElFTkSuQmCC', 'base64')
await page.route('https://images.invalid/**', (route) => route.fulfill({ status: 200, contentType: 'image/png', body: PNG }))
await page.goto(base)
const designs = await page.evaluate(() => window.__designs)
const pages = await page.evaluate(() => window.__pages)
mkdirSync(path.join(here, 'website-responsive/shots'), { recursive: true })

const failures = []
let checks = 0
for (const design of designs) {
  await page.goto(`${base}/?design=${design}`)
  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: 900 })
    for (const p of pages) {
      await page.evaluate((v) => window.__setView(v), { design, page: p })
      await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))))
      const r = await page.evaluate(PROBE)
      checks += 1
      const where = `${design} /${p} @${width}`
      if (r.scroll) failures.push(`${where}: the page scrolls sideways`)
      if (r.offenders.length) failures.push(`${where}: off-screen: ${r.offenders.join(' | ')}`)
      if (r.small.length) failures.push(`${where}: small header targets: ${r.small.join(', ')}`)
      if (width < 900 && !r.menuShown) failures.push(`${where}: no menu button below 900px`)
      if (width >= 900 && (r.navShown ? r.navClipped : !r.menuShown)) failures.push(`${where}: header navigation clipped, or hidden with no menu button`)
      if (r.flush.length) failures.push(`${where}: touching the screen edge: ${r.flush.join(' | ')}`)
      if (r.ctaShown && r.menuShown) failures.push(`${where}: contact action shows beside the menu button`)
      if (r.navShown && r.menuShown) failures.push(`${where}: both the navigation and the menu button show`)
      if (SHOT_WIDTHS.has(width) && SHOT_PAGES.has(p) && ['neighbourhood-pharmacy', 'specialist-hospital', 'beauty-label', 'manufacturer-trade', 'health-services'].includes(design)) {
        await page.screenshot({ path: path.join(here, `website-responsive/shots/${design}-${p || 'home'}-${width}.png`), fullPage: true })
      }
    }
    await page.evaluate((v) => window.__setView(v), { design, page: '' })
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    if (await page.locator('.cw-menu-btn').isVisible()) {
      await page.click('.cw-menu-btn')
      const drawer = await page.evaluate(() => {
        const panel = document.querySelector('.cw-drawer-panel')
        if (!panel) return { open: false }
        const r = panel.getBoundingClientRect()
        return { open: true, inside: r.left >= -1 && r.right <= document.documentElement.clientWidth + 1, links: panel.querySelectorAll('nav a').length, focused: panel.contains(document.activeElement) }
      })
      if (!drawer.open || !drawer.inside || drawer.links < 2 || !drawer.focused) failures.push(`${design} menu @${width}: ${JSON.stringify(drawer)}`)
      await page.keyboard.press('Escape')
      const closed = await page.evaluate(() => !document.querySelector('.cw-drawer-panel'))
      if (!closed) failures.push(`${design} menu @${width}: Escape did not close it`)
      checks += 1
    }
  }
}
await browser.close()
await new Promise((resolve) => server.httpServer.close(resolve))

console.log(`${checks} checks across ${designs.length} designs, ${pages.length} pages, widths ${WIDTHS.join(', ')}`)
if (errors.length) console.log(`Page errors:\n  ${[...new Set(errors)].join('\n  ')}`)
if (failures.length) {
  console.log(`${failures.length} failure(s):\n  ${failures.slice(0, 400).join('\n  ')}`)
  process.exit(1)
}
console.log('No overflow, clipped navigation, small header targets or broken mobile menus.')
