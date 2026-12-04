import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react'
import ArticleEditor, { normaliseLinkUrl } from './ArticleEditor.jsx'

// Feature 3 regression suite. newsArticle.test.jsx mocks ArticleEditor, so it
// can never catch the blank-page crash that shipped here: renderArticleHtml
// used to call .split() on whatever b.content held, which threw a TypeError
// on non-string content and (with no ErrorBoundary) unmounted the whole app.
// These tests render the REAL editor in read-only mode against the malformed
// shapes that historically reached it.

describe('ArticleEditor read-only rendering (Feature 3 regression)', () => {
  it('renders a valid JSON block string', () => {
    render(<ArticleEditor value='[{"id":"a","type":"text","content":"**Hello** world"}]' readOnly />)
    expect(screen.getByText('Hello')).toBeInTheDocument()
    expect(screen.getByText('Hello').tagName).toBe('STRONG')
  })

  it('renders legacy plain text', () => {
    render(<ArticleEditor value="just plain text" readOnly />)
    expect(screen.getByText(/just plain text/)).toBeInTheDocument()
  })

  it('renders a drawing block without crashing', () => {
    expect(() => render(<ArticleEditor value='[{"id":"a","type":"drawing","strokes":[]}]' readOnly />)).not.toThrow()
  })

  it('does not crash when a text block has object content (the historic crash)', () => {
    const body = JSON.stringify([{ id: 'a', type: 'text', content: { text: 'leaky object' } }])
    expect(() => render(<ArticleEditor value={body} readOnly />)).not.toThrow()
  })

  it('does not crash when a text block content is null or missing', () => {
    expect(() => render(<ArticleEditor value='[{"id":"a","type":"text"}]' readOnly />)).not.toThrow()
    expect(() => render(<ArticleEditor value='[{"id":"a","type":"text","content":null}]' readOnly />)).not.toThrow()
    expect(() => render(<ArticleEditor value={null} readOnly />)).not.toThrow()
  })

  it('renders a JSON array value (already-parsed object) without crashing', () => {
    const arr = [{ id: 'a', type: 'text', content: 'from array' }]
    expect(() => render(<ArticleEditor value={arr} readOnly />)).not.toThrow()
  })
})

describe('colour formatting (issue #3)', () => {
  const CORRUPTED = JSON.stringify([{
    id: 'a', type: 'text',
    content: '**==color|Why does a wound itch?\n**==color|\nBecause new skin forms.',
  }])

  it('renders an already-corrupted article with no marker characters visible', () => {
    const { container } = render(<ArticleEditor value={CORRUPTED} readOnly />)
    expect(container.textContent).not.toContain('==color|')
    expect(container.textContent).not.toContain('color|')
    expect(container.textContent).toContain('Why does a wound itch?')
    expect(container.textContent).toContain('Because new skin forms.')
  })

  it('repairs a corrupted article on load so it can be edited and reposted', () => {
    let emitted = null
    render(<ArticleEditor value={CORRUPTED} onChange={(v) => { emitted = v }} />)
    // The initial onChange fires with the repaired content
    expect(emitted).not.toBeNull()
    expect(emitted).not.toContain('==color|')
    const blocks = JSON.parse(emitted)
    expect(blocks).toHaveLength(1)
    expect(blocks[0].content).toContain('Why does a wound itch?')
    expect(blocks[0].content).toContain('Because new skin forms.')
  })

  it('offers six real colour swatches, none of them undefined', () => {
    render(<ArticleEditor value='[{"id":"a","type":"text","content":"x"}]' onChange={() => {}} />)
    const swatches = screen.getAllByRole('button', { name: /^Highlight in / })
    expect(swatches).toHaveLength(6)
    swatches.forEach((s) => {
      expect(s.style.background).not.toBe('')
      expect(s.getAttribute('aria-label')).not.toContain('undefined')
    })
  })
})

// WYSIWYG: the editing surface now renders formatted text directly — there is
// no separate preview pane. contentEditable is seeded from stored markers via
// renderArticleHtml, and the toolbar applies formatting via execCommand.
describe('ArticleEditor WYSIWYG contentEditable', () => {
  beforeEach(() => {
    // Mock execCommand for JSDOM (not natively supported)
    document.execCommand = vi.fn()
  })

  it('renders a contentEditable div with article content', () => {
    render(<ArticleEditor value='[{"id":"a","type":"text","content":"**Hello** world"}]' onChange={() => {}} />)
    const editor = screen.getByTestId('article-editor')
    expect(editor).toBeInTheDocument()
    expect(editor.getAttribute('contenteditable')).toBe('true')
    expect(editor.innerHTML).toContain('<strong>')
    expect(editor.textContent).toContain('Hello')
  })

  it('does not show a separate preview pane', () => {
    render(<ArticleEditor value='[{"id":"a","type":"text","content":"**Bold** text"}]' onChange={() => {}} />)
    expect(screen.queryByTestId('article-preview')).not.toBeInTheDocument()
  })

  it('bold button calls execCommand', () => {
    render(<ArticleEditor value='[{"id":"a","type":"text","content":"hello"}]' onChange={() => {}} />)
    const boldBtn = screen.getByRole('button', { name: 'Bold' })
    fireEvent.click(boldBtn)
    expect(document.execCommand).toHaveBeenCalledWith('bold', false, null)
  })

  it('italic button calls execCommand', () => {
    render(<ArticleEditor value='[{"id":"a","type":"text","content":"hello"}]' onChange={() => {}} />)
    const italicBtn = screen.getByRole('button', { name: 'Italic' })
    fireEvent.click(italicBtn)
    expect(document.execCommand).toHaveBeenCalledWith('italic', false, null)
  })

  it('highlight button calls execCommand with hiliteColor', () => {
    render(<ArticleEditor value='[{"id":"a","type":"text","content":"hello"}]' onChange={() => {}} />)
    const yellowBtn = screen.getByLabelText('Highlight in yellow')
    fireEvent.click(yellowBtn)
    expect(document.execCommand).toHaveBeenCalledWith('hiliteColor', false, '#fde68a')
  })

  it('seeds editor HTML from stored markers on mount', () => {
    render(<ArticleEditor value='[{"id":"a","type":"text","content":"**bold** and *italic*"}]' onChange={() => {}} />)
    const editor = screen.getByTestId('article-editor')
    expect(editor.innerHTML).toContain('<strong>bold</strong>')
    expect(editor.innerHTML).toContain('<em>italic</em>')
  })

  it('emits markers on blur after editing', () => {
    let emitted = null
    render(<ArticleEditor value='[{"id":"a","type":"text","content":"hello"}]' onChange={(v) => { emitted = v }} />)
    const editor = screen.getByTestId('article-editor')
    // Simulate user typing by changing innerHTML directly
    editor.innerHTML = '<p><strong>hello world</strong></p>'
    fireEvent.blur(editor)
    const blocks = JSON.parse(emitted)
    expect(blocks[0].content).toBe('**hello world**')
  })

  it('never renders a preview in read-only mode (the article body is already rendered)', () => {
    render(<ArticleEditor value='[{"id":"a","type":"text","content":"**published**"}]' readOnly />)
    expect(screen.queryByTestId('article-preview')).not.toBeInTheDocument()
    expect(screen.queryByTestId('article-editor')).not.toBeInTheDocument()
  })
})

describe('ArticleEditor images, links and headings (Phase 2)', () => {
  const PATH = '10000000-0000-4000-8000-000000000001/1733330000000-ab12cd.jpg'
  const lastBody = (onChange) => JSON.parse(onChange.mock.calls.at(-1)[0])
  const pick = (file) => fireEvent.change(screen.getByLabelText('Choose an image to insert'), { target: { files: [file] } })
  const photo = () => new File(['x'], 'p.jpg', { type: 'image/jpeg' })

  beforeEach(() => {
    globalThis.URL.createObjectURL = vi.fn(() => 'blob:preview')
    globalThis.URL.revokeObjectURL = vi.fn()
    document.execCommand = vi.fn()
  })

  it('offers no image button without an uploader (feed article posts)', () => {
    render(<ArticleEditor value="" onChange={() => {}} />)
    expect(screen.queryByRole('button', { name: /^image$/i })).not.toBeInTheDocument()
  })

  it('inserts an uploaded image at the cursor, splitting the paragraph, and stores only its path, size and text', async () => {
    let finish
    const onUploadImage = vi.fn(() => new Promise((r) => { finish = r }))
    const onChange = vi.fn()
    const onUploadingChange = vi.fn()
    render(<ArticleEditor value={JSON.stringify([{ id: 'a', type: 'text', content: 'Before after' }])} onChange={onChange} onUploadImage={onUploadImage} onUploadingChange={onUploadingChange} />)
    const editor = screen.getByTestId('article-editor')
    fireEvent.click(editor)
    const textNode = editor.querySelector('p').firstChild
    window.getSelection().collapse(textNode, 6)
    fireEvent.mouseDown(screen.getByRole('button', { name: /^image$/i }))
    pick(photo())

    expect(await screen.findByText('Uploading image…')).toBeInTheDocument()
    expect(onUploadingChange).toHaveBeenLastCalledWith(1)
    expect(lastBody(onChange).map((b) => b.type)).toEqual(['text', 'text']) // the uploading image is not stored yet

    await act(async () => { finish({ path: PATH, width: 1600, height: 900 }) })
    const blocks = lastBody(onChange)
    expect(blocks.map((b) => b.type)).toEqual(['text', 'image', 'text'])
    expect(blocks[0].content).toBe('Before')
    expect(blocks[2].content.trim()).toBe('after')
    expect(blocks[1]).toEqual({ id: blocks[1].id, type: 'image', path: PATH, alt: '', width: 1600, height: 900 })
    expect(onUploadingChange).toHaveBeenLastCalledWith(0)

    fireEvent.change(screen.getByLabelText(/Image description \(alt text\)/), { target: { value: 'A nurse weighing a baby' } })
    fireEvent.change(screen.getByLabelText('Caption (optional)'), { target: { value: 'Kano, May 2026' } })
    expect(lastBody(onChange)[1]).toMatchObject({ alt: 'A nurse weighing a baby', caption: 'Kano, May 2026' })
  })

  it('asks for alt text until it is given', async () => {
    render(<ArticleEditor value={JSON.stringify([{ id: 'i', type: 'image', path: PATH, alt: '' }])} onChange={() => {}} onUploadImage={vi.fn()} />)
    const alt = screen.getByLabelText(/Image description \(alt text\)/)
    expect(alt).toHaveAttribute('aria-invalid', 'true')
    expect(screen.getByText(/Required: readers using a screen reader/)).toBeInTheDocument()
    fireEvent.change(alt, { target: { value: 'x' } })
    expect(alt).toHaveAttribute('aria-invalid', 'false')
  })

  it('explains a failed upload and drops the placeholder', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const onChange = vi.fn()
    render(<ArticleEditor value="" onChange={onChange} onUploadImage={vi.fn(async () => { throw new Error('This image is larger than 5 MB. Choose a smaller image.') })} />)
    fireEvent.mouseDown(screen.getByRole('button', { name: /^image$/i }))
    pick(photo())
    expect(await screen.findByRole('alert')).toHaveTextContent('larger than 5 MB')
    expect(screen.queryByText('Uploading image…')).not.toBeInTheDocument()
    expect(lastBody(onChange).some((b) => b.type === 'image')).toBe(false)
  })

  it('moves an image among the paragraphs and removes it on a second tap', () => {
    const onChange = vi.fn()
    const value = JSON.stringify([{ id: 'a', type: 'text', content: 'One' }, { id: 'i', type: 'image', path: PATH, alt: 'x' }, { id: 'b', type: 'text', content: 'Two' }])
    render(<ArticleEditor value={value} onChange={onChange} onUploadImage={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: 'Move image down' }))
    expect(lastBody(onChange).map((b) => b.id)).toEqual(['a', 'b', 'i'])
    expect(screen.getByRole('button', { name: 'Move image down' })).toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: 'Move image up' }))
    fireEvent.click(screen.getByRole('button', { name: 'Move image up' }))
    expect(lastBody(onChange).map((b) => b.id)).toEqual(['i', 'a', 'b'])
    fireEvent.click(screen.getByRole('button', { name: 'Remove image' }))
    expect(lastBody(onChange)).toHaveLength(3)
    fireEvent.click(screen.getByRole('button', { name: 'Confirm removing this image' }))
    expect(lastBody(onChange).map((b) => b.id)).toEqual(['a', 'b'])
  })

  it('replaces an image, keeping its description', async () => {
    const onChange = vi.fn()
    const NEW = '10000000-0000-4000-8000-000000000001/1733330000999-zz.jpg'
    render(<ArticleEditor value={JSON.stringify([{ id: 'i', type: 'image', path: PATH, alt: 'Kept' }])} onChange={onChange} onUploadImage={vi.fn(async () => ({ path: NEW }))} />)
    fireEvent.change(screen.getByLabelText('Choose a replacement image'), { target: { files: [photo()] } })
    await waitFor(() => expect(lastBody(onChange)[0]).toEqual({ id: 'i', type: 'image', path: NEW, alt: 'Kept' }))
  })

  it('headings and lists use the browser’s editing commands', () => {
    document.queryCommandValue = vi.fn(() => '')
    render(<ArticleEditor value="" onChange={() => {}} />)
    fireEvent.click(screen.getByRole('button', { name: 'Heading' }))
    fireEvent.click(screen.getByRole('button', { name: 'Bulleted list' }))
    fireEvent.click(screen.getByRole('button', { name: 'Numbered list' }))
    expect(document.execCommand.mock.calls.map((c) => [c[0], c[2]])).toEqual([['formatBlock', 'h2'], ['insertUnorderedList', null], ['insertOrderedList', null]])
  })

  it('refuses a link address that is not a web or email address', () => {
    render(<ArticleEditor value="" onChange={() => {}} />)
    fireEvent.click(screen.getByRole('button', { name: 'Link' }))
    fireEvent.change(screen.getByLabelText('Link address'), { target: { value: 'javascript:alert(1)' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add link' }))
    expect(screen.getByRole('alert')).toHaveTextContent(/Enter a web address/)
    expect(document.execCommand).not.toHaveBeenCalledWith('createLink', expect.anything(), expect.anything())
  })
})

describe('normaliseLinkUrl', () => {
  it.each([
    ['who.int/news', 'https://who.int/news'],
    ['https://ncdc.gov.ng/a?b=1', 'https://ncdc.gov.ng/a?b=1'],
    ['http://example.com', 'http://example.com'],
    ['mailto:news@carefind.ng', 'mailto:news@carefind.ng'],
    ['javascript:alert(1)', null],
    ['data:text/html,x', null],
    ['https://exa mple.com', null],
    ['', null],
  ])('%s → %s', (input, out) => {
    expect(normaliseLinkUrl(input)).toBe(out)
  })
})
