// A small drawing of a website template, built from the template's own tokens (layout, colours, corners, header,
// banner, section bands and heading font). Drawn as SVG so the gallery shows many templates without rendering many
// websites or loading any image. Decorative: the card next to it names and describes the template.
import { memo } from 'react'
import { readableOn } from '@care-ecosystem/shared-website'

const HEADING_FONT = {
  modern: "'Inter', 'Segoe UI', system-ui, sans-serif",
  classic: "'Iowan Old Style', 'Palatino Linotype', Georgia, serif",
  friendly: "'Avenir Next', 'Avenir', 'Nunito', 'Segoe UI', system-ui, sans-serif",
}
const CORNER = { soft: 5, rounded: 9, crisp: 1 }

function TemplateThumbnail({ design }) {
  const { primaryColor: p, accentColor: a } = design.colors
  const t = design.design
  const r = CORNER[t.shape] ?? 5
  const onP = readableOn(p)
  const headerBrand = t.header === 'brand' || ['general', 'manufacturer'].includes(design.layout)
  const heroBrand = t.hero === 'brand'
  const band = t.bands === 'tinted' ? `${p}14` : t.bands === 'plain' ? '#ffffff' : '#f3f4f6'
  const font = HEADING_FONT[t.typography] || HEADING_FONT.modern
  const layout = design.layout
  const heroDark = heroBrand || layout === 'manufacturer'
  const heroFill = heroBrand ? p : layout === 'manufacturer' ? '#0f172a' : layout === 'cosmetics' ? '#fbf3ee' : `${p}12`
  const heroText = heroDark ? (heroBrand ? onP : '#ffffff') : '#111827'
  const centred = layout === 'cosmetics' || layout === 'general'

  return (
    <svg viewBox='0 0 320 200' width='100%' role='presentation' aria-hidden='true' focusable='false' style={{ display: 'block', background: '#fff' }}>
      {/* Header */}
      <rect x='0' y='0' width='320' height='22' fill={headerBrand ? p : '#ffffff'} />
      {!headerBrand && <rect x='0' y='22' width='320' height='1' fill='#e5e7eb' />}
      <rect x='10' y='6' width='10' height='10' rx={Math.min(r, 5)} fill={headerBrand ? `${onP}55` : `${p}33`} />
      <rect x='25' y='9' width='46' height='4' rx='2' fill={headerBrand ? onP : '#111827'} opacity='.85' />
      {[0, 1, 2].map((i) => <rect key={i} x={210 + i * 26} y='9' width='20' height='4' rx='2' fill={headerBrand ? onP : '#6b7280'} opacity='.6' />)}

      {/* Banner */}
      <rect x='0' y='23' width='320' height='82' fill={heroFill} />
      {layout === 'cosmetics' && <circle cx='250' cy='60' r='38' fill={`${a}33`} />}
      {layout === 'manufacturer' && <rect x='0' y='23' width='320' height='82' fill={`url(#shade-${design.id})`} />}
      <defs>
        <linearGradient id={`shade-${design.id}`} x1='0' y1='1' x2='0' y2='0'>
          <stop offset='0' stopColor={p} stopOpacity='.55' />
          <stop offset='1' stopColor={p} stopOpacity='0' />
        </linearGradient>
      </defs>
      <text x={centred ? 160 : 14} y='54' textAnchor={centred ? 'middle' : 'start'} fontFamily={font} fontWeight='800' fontSize='17' fill={heroText}>Aa Care</text>
      <rect x={centred ? 105 : 14} y='62' width='110' height='4' rx='2' fill={heroText} opacity='.55' />
      <rect x={centred ? 120 : 14} y='70' width='80' height='4' rx='2' fill={heroText} opacity='.4' />
      <rect x={centred ? 132 : 14} y='81' width='56' height='13' rx={t.shape === 'crisp' ? 2 : 7} fill={heroDark ? heroText : p} />
      {!centred && layout !== 'manufacturer' && (
        layout === 'pharmacy'
          ? <g><rect x='196' y='32' width='112' height='64' rx={r} fill='#ffffff' stroke='#e5e7eb' />{[0, 1, 2, 3].map((i) => <rect key={i} x='206' y={44 + i * 11} width='92' height='3' rx='1.5' fill='#9ca3af' />)}</g>
          : <rect x='196' y='31' width='112' height='66' rx={r} fill={heroBrand ? `${onP}26` : p} opacity={heroBrand ? 1 : 0.85} />
      )}

      {/* A band of cards */}
      <rect x='0' y='105' width='320' height='95' fill={band} />
      <rect x='14' y='115' width='70' height='5' rx='2.5' fill='#111827' opacity='.8' />
      {[0, 1, 2].map((i) => (
        <g key={i}>
          <rect x={14 + i * 100} y='128' width='92' height='60' rx={r} fill='#ffffff' stroke='#e5e7eb' />
          <rect x={22 + i * 100} y='136' width='22' height='22' rx={Math.min(r, 6)} fill={i === 1 ? `${a}33` : `${p}26`} />
          <rect x={22 + i * 100} y='164' width='60' height='4' rx='2' fill='#374151' opacity='.7' />
          <rect x={22 + i * 100} y='173' width='44' height='3' rx='1.5' fill='#9ca3af' />
        </g>
      ))}
    </svg>
  )
}

export default memo(TemplateThumbnail)
