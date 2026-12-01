// A business's own product categories (pharmacy feedback 2026-12, item 2; carehub_20270222_business_product_categories).
// The category list was fixed (Medicines, Skincare, Cosmetics, …): a blood tonic could not be filed as one.
import { describe, it, expect, vi, afterEach } from 'vitest'
import { createRoot } from 'react-dom/client'
import { act, useState } from 'react'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

import { mergeCategories, findCategory, categoryNameError, cleanCategoryName, createCategoryRepository } from './productCategories'
import { useProductCategories } from './hooks/useProductCategories'
import CategoryField from './components/CategoryField'
import { PRODUCT_CATS } from '../../config/constants'

afterEach(() => { document.body.innerHTML = '' })

function setValue(el, value) {
  const proto = el.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype
  Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
  el.dispatchEvent(new Event('change', { bubbles: true }))
}
const click = async (host, text) => { await act(async () => { [...host.querySelectorAll('button')].find(b => b.textContent.includes(text)).click() }) }

describe('category list', () => {
  it('standard categories first, then the business\'s own and those in use, once each ignoring case', () => {
    const list = mergeCategories(['Blood tonics', 'cosmetics'], ['BLOOD TONICS', 'Anti-malaria', 'Medicines', ''])
    expect(list.slice(0, PRODUCT_CATS.length)).toEqual(PRODUCT_CATS)
    expect(list.slice(PRODUCT_CATS.length)).toEqual(['Anti-malaria', 'Blood tonics'])
  })

  it('finds an existing spelling; validates and cleans names', () => {
    expect(findCategory(['Blood tonics'], ' blood   TONICS ')).toBe('Blood tonics')
    expect(findCategory(['Blood tonics'], 'Tonic')).toBeNull()
    expect(cleanCategoryName('  Blood   tonics ')).toBe('Blood tonics')
    expect(categoryNameError('   ')).toBe('Enter a name for the category.')
    expect(categoryNameError('x'.repeat(61))).toBe('Use up to 60 characters.')
    expect(categoryNameError('Blood tonics')).toBe('')
  })
})

describe('category repository', () => {
  it('lists the business\'s categories; before the database update it lists none', async () => {
    const request = vi.fn().mockResolvedValue([{ name: 'Blood tonics' }])
    expect(await createCategoryRepository(request).list('biz-1')).toEqual(['Blood tonics'])
    expect(request.mock.calls[0][0]).toBe('business_product_categories?business_id=eq.biz-1&select=name&order=name.asc')
    const missing = vi.fn().mockRejectedValue(new Error('Supabase error (404): Could not find the table \'public.business_product_categories\' in the schema cache'))
    expect(await createCategoryRepository(missing).list('biz-1')).toEqual([])
  })

  it('creates a cleaned name; a duplicate is not an error; no table means "for this product only"', async () => {
    const request = vi.fn().mockResolvedValue('')
    expect(await createCategoryRepository(request).create('biz-1', '  Blood  tonics ')).toEqual({ name: 'Blood tonics', saved: true })
    expect(JSON.parse(request.mock.calls[0][1].body)).toEqual({ business_id: 'biz-1', name: 'Blood tonics' })
    const dup = vi.fn().mockRejectedValue(new Error('Supabase error (409): duplicate key value violates unique constraint "business_product_categories_name_uniq"'))
    expect(await createCategoryRepository(dup).create('biz-1', 'Blood tonics')).toEqual({ name: 'Blood tonics', saved: true })
    const missing = vi.fn().mockRejectedValue(new Error('Supabase error (404): PGRST205 Could not find the table'))
    expect(await createCategoryRepository(missing).create('biz-1', 'Blood tonics')).toEqual({ name: 'Blood tonics', saved: false })
    await expect(createCategoryRepository(request).create('biz-1', ' ')).rejects.toThrow('Enter a name for the category.')
  })
})

// The field as Inventory and Purchases use it: the hook loads the business's list and creates through the repository.
function Harness({ repo, products = [], initial = 'Medicines', onValue }) {
  const cats = useProductCategories('biz-1', products, repo)
  const [value, setValue] = useState(initial)
  return <CategoryField id='cat' value={value} onChange={(v) => { setValue(v); onValue?.(v) }} categories={cats.categories} onCreate={cats.create} />
}
async function mount(props) {
  const host = document.createElement('div')
  document.body.appendChild(host)
  await act(async () => { createRoot(host).render(<Harness {...props} />) })
  return host
}
function fakeRepo(saved = []) {
  const store = [...saved]
  return {
    store,
    list: vi.fn(async () => [...store]),
    create: vi.fn(async (_b, name) => { store.push(name); return { name, saved: true } }),
  }
}

describe('Create new category', () => {
  it('offers the standard list, the business\'s saved categories and those its products use, then "Create new category"', async () => {
    const host = await mount({ repo: fakeRepo(['Blood tonics']), products: [{ category: 'ANTIMALARIA' }] })
    const options = [...host.querySelectorAll('#cat option')].map(o => o.textContent)
    expect(options).toEqual([...PRODUCT_CATS, 'ANTIMALARIA', 'Blood tonics', '+ Create new category…'])
  })

  it('creates a category, saves it to the business\'s list and selects it; it is offered next time', async () => {
    const repo = fakeRepo()
    const onValue = vi.fn()
    const host = await mount({ repo, onValue })
    await act(async () => { setValue(host.querySelector('#cat'), '__create_category__') })
    const name = host.querySelector('#cat-new')
    expect(document.activeElement).toBe(name)
    expect(host.querySelector('label').getAttribute('for')).toBe('cat-new')
    await act(async () => { setValue(name, 'Blood tonics') })
    await click(host, 'Add category')
    expect(repo.create).toHaveBeenCalledWith('biz-1', 'Blood tonics')
    expect(onValue).toHaveBeenLastCalledWith('Blood tonics')
    expect(host.querySelector('#cat').value).toBe('Blood tonics')
    expect(host.textContent).toContain('"Blood tonics" was added to your categories.')
    // A second form for the same business finds it in the saved list.
    const again = await mount({ repo })
    expect([...again.querySelectorAll('#cat option')].map(o => o.textContent)).toContain('Blood tonics')
  })

  it('a name that already exists (any capitalisation) selects it instead of creating a duplicate', async () => {
    const repo = fakeRepo(['Blood tonics'])
    const host = await mount({ repo })
    await act(async () => { setValue(host.querySelector('#cat'), '__create_category__') })
    await act(async () => { setValue(host.querySelector('#cat-new'), 'BLOOD TONICS') })
    await click(host, 'Add category')
    expect(repo.create).not.toHaveBeenCalled()
    expect(host.querySelector('#cat').value).toBe('Blood tonics')
    expect(host.textContent).toContain('"Blood tonics" already exists, so it was selected.')
  })

  it('a blank name is refused with a message tied to the field; Cancel goes back to the list unchanged', async () => {
    const repo = fakeRepo()
    const host = await mount({ repo })
    await act(async () => { setValue(host.querySelector('#cat'), '__create_category__') })
    await click(host, 'Add category')
    const input = host.querySelector('#cat-new')
    expect(host.querySelector('[role="alert"]').textContent).toBe('Enter a name for the category.')
    expect(input.getAttribute('aria-invalid')).toBe('true')
    expect(input.getAttribute('aria-describedby')).toBe('cat-error')
    await click(host, 'Cancel')
    expect(host.querySelector('#cat').value).toBe('Medicines')
    expect(repo.create).not.toHaveBeenCalled()
  })

  it('when saving fails, the name stays to try again and the product keeps its category', async () => {
    const repo = fakeRepo()
    repo.create.mockRejectedValueOnce(new Error('Failed to fetch'))
    const host = await mount({ repo })
    await act(async () => { setValue(host.querySelector('#cat'), '__create_category__') })
    await act(async () => { setValue(host.querySelector('#cat-new'), 'Blood tonics') })
    await click(host, 'Add category')
    expect(host.textContent).toContain('The category could not be saved. Check your connection and try again.')
    expect(host.querySelector('#cat-new').value).toBe('Blood tonics')
  })

  it('a product\'s own category that is in no list stays selectable', async () => {
    const host = await mount({ repo: fakeRepo(), initial: 'Legacy cat' })
    expect(host.querySelector('#cat').value).toBe('Legacy cat')
  })
})
