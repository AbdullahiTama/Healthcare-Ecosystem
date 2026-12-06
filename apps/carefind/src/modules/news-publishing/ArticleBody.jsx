// One renderer for an article body, used wherever an article is read: the composer preview, the article page, the
// admin review and feed article posts (through ArticleEditor's read mode). Blocks render in the order the writer
// placed them; images stay where they were inserted.
//
// Every view that uses it shows the story's headline above the body, so the writer's "# Heading" is rendered one
// level down (h2, never past h6) at the same size: one h1 per page, and an outline screen readers can follow.
//
// Text goes through renderArticleHtml, which escapes before formatting. Image URLs are built from the stored path by
// newsImageUrl and never taken from the body (articleBlocks.js).
import { theme } from '../../styles/theme'
import { renderArticleHtml } from './articleFormat'
import { newsImageUrl, parseArticleBlocks } from './articleBlocks.js'
import DrawingBlock from './DrawingBlock.jsx'

const noop = () => {}

export function ArticleImage({ block, imageBaseUrl }) {
  const src = imageBaseUrl ? newsImageUrl(block.path, imageBaseUrl) : newsImageUrl(block.path)
  if (!src) return null
  const sized = Number.isFinite(block.width) && Number.isFinite(block.height)
  return (
    <figure className="cf-article-figure" style={{ margin: '14px 0 18px' }}>
      <img
        src={src}
        alt={block.alt || ''}
        loading="lazy"
        decoding="async"
        {...(sized ? { width: block.width, height: block.height } : {})}
        style={{ display: 'block', width: '100%', height: 'auto', borderRadius: 6, background: theme.bg }}
      />
      {block.caption && (
        <figcaption style={{ marginTop: 6, fontFamily: theme.fontFamily, fontSize: 12.5, lineHeight: 1.45, color: theme.textLight }}>
          {block.caption}
        </figcaption>
      )}
    </figure>
  )
}

// textSize: the body text size in pixels (15 by default; the article page reads at 17).
export default function ArticleBody({ value, blocks: givenBlocks, imageBaseUrl, textSize = 15 }) {
  const blocks = givenBlocks || parseArticleBlocks(value)
  return (
    <div style={{ fontFamily: 'Georgia, serif' }}>
      {blocks.map((b) => {
        if (b.type === 'drawing') return <DrawingBlock key={b.id} block={b} onChange={noop} onDelete={noop} readOnly />
        if (b.type === 'image') return <ArticleImage key={b.id} block={b} imageBaseUrl={imageBaseUrl} />
        return (
          <div
            key={b.id}
            className="article-body"
            dangerouslySetInnerHTML={{ __html: renderArticleHtml(b.content, { headingOffset: 1 }) }}
            style={{ fontSize: textSize, lineHeight: 1.75, color: theme.textDark, marginBottom: 12 }}
          />
        )
      })}
    </div>
  )
}
