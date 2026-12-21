'use client'

import { useState, useEffect } from 'react'
import { ipc } from '@/lib/ipc'

// ─── Avatar fallback ─────────────────────────────────────────────────────────

// Meta FDS spectrum — pairs of accent + slightly darker variant for gradient avatars on white
const PALETTE: [string, string][] = [
  ['#7C5CFF', '#5B3FE8'], ['#A121CE', '#6F1B91'], ['#2ABBA7', '#1F8478'],
  ['#FB724B', '#C8431F'], ['#F3425F', '#C81F3D'], ['#54C7EC', '#2A8FB5'],
  ['#FF66BF', '#C73D93'], ['#C99518', '#8E6610'],
]

function hashPalette(name: string): [string, string] {
  let h = 0
  for (const c of name) h = ((h * 31) + c.charCodeAt(0)) & 0xffff
  return PALETTE[h % PALETTE.length]
}

// One letter on a small avatar (two would shrink to an unreadable 5px), up to
// two from 24px. Letters of any script count, so "Ørsted" reads "Ø", not "?".
function initials(company: string, max: number): string {
  return company
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .split(/\s+/).filter(Boolean).slice(0, max)
    .map(w => [...w][0]).join('').toUpperCase() || '?'
}

// ─── Component ────────────────────────────────────────────────────────────────

interface CompanyLogoProps {
  company: string
  size?: number
  className?: string
}

// Decorative: every caller sets the company's name beside it, so the avatar
// is hidden from assistive tech rather than read twice.
export function CompanyLogo({ company, size = 20, className }: CompanyLogoProps) {
  const [dataUrl, setDataUrl] = useState<string | null>(null)
  // A rounded square whose corner grows with it (about a fifth of the side),
  // so a 14px mark and a 44px one read as the same shape.
  const radius = Math.max(3, Math.round(size * 0.2))
  const small = size < 24
  const abbr = initials(company, small ? 1 : 2)
  const fontSize = Math.round(size * (small ? 0.5 : abbr.length > 1 ? 0.38 : 0.46))

  useEffect(() => {
    let cancelled = false
    setDataUrl(null)
    // The main process picks the domain (it can read user/portals.yml).
    ipc.fetchLogo(company).then(url => {
      if (!cancelled) setDataUrl(url)
    }).catch(() => {
      if (!cancelled) setDataUrl('')
    })
    return () => { cancelled = true }
  }, [company])

  const baseStyle: React.CSSProperties = {
    width: size, height: size, minWidth: size,
    borderRadius: radius,
    overflow: 'hidden',
    display: 'flex', alignItems: 'center', justifyContent: 'center',
  }

  // Loading (null) or no logo ('') — the initials avatar, so nothing flashes.
  if (!dataUrl) {
    const [from, to] = hashPalette(company)
    return (
      <div
        className={className}
        aria-hidden
        style={{
          ...baseStyle,
          background: `linear-gradient(135deg, ${from}, ${to})`,
          fontSize, fontWeight: 600, color: '#fff',
          // Line-height 1 centres the cap height in the box instead of the
          // font's ascender space.
          lineHeight: 1,
          userSelect: 'none', letterSpacing: abbr.length > 1 ? '-0.02em' : 0,
        }}
      >
        {abbr}
      </div>
    )
  }

  // A logo image on white, with a faint inner edge so a white mark keeps its
  // outline on a white card.
  return (
    <div
      className={['outline outline-1 -outline-offset-1 outline-border-default/70', className].filter(Boolean).join(' ')}
      aria-hidden
      style={{ ...baseStyle, background: '#fff' }}
    >
      <img
        src={dataUrl}
        alt=""
        width={size}
        height={size}
        draggable={false}
        style={{ objectFit: 'contain', width: '100%', height: '100%' }}
        onError={() => setDataUrl('')}
      />
    </div>
  )
}
