import { describe, it, expect } from 'vitest'
import { render, screen } from '@testing-library/react'
import ArticleBody from './ArticleBody.jsx'

// Reading views show the headline above the body, so the writer's headings start one level down (Phase 5).
describe('ArticleBody', () => {
  it('renders the writer\'s "# Heading" as h2 (same size), never an h1; text at the size asked for', () => {
    const { container } = render(<ArticleBody value={JSON.stringify([{ id: 'a', type: 'text', content: '# Why it matters\n## Details\nText' }])} textSize={17} />)
    expect(screen.getByRole('heading', { level: 2, name: 'Why it matters' })).toHaveStyle({ fontSize: '22px' })
    expect(screen.getByRole('heading', { level: 3, name: 'Details' })).toBeInTheDocument()
    expect(screen.queryByRole('heading', { level: 1 })).toBeNull()
    expect(container.querySelector('.article-body')).toHaveStyle({ fontSize: '17px' })
  })
})
