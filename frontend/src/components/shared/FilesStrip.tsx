'use client'

import { useEffect, useState } from 'react'
import { ipc } from '@/lib/ipc'
import { useAppStore } from '@/store/app'
import { FileText, BookOpen } from 'lucide-react'
import { clsx } from 'clsx'
import { Tip } from '@/components/ui'
import { mirroredPathCandidates } from '@/lib/reportMatch'
import {
  findCvFile,
  findCvSidecar,
  readinessFromInputs,
  type AtsReadiness,
} from '@/lib/atsReadiness'

interface FilesStripProps {
  company: string
  role: string
  size?: 'sm' | 'md'
  className?: string
}

// Visual indicator for which generated artifacts exist for a given listing.
// Tinted square = file present (clickable, opens with the system viewer).
// Dashed outline square = not generated yet (visual only).
//
// The CV icon additionally carries an **ATS-coverage badge** when a tailored CV
// has been ATS-measured: pdf mode persists the measured keyword coverage to a
// sidecar (`output/cv-…-{date}.ats.json`) next to the CV, and this strip reads it
// so "is this ready to send?" reflects tailoring *quality*, not just file
// presence. A CV present without a sidecar reads as "not ATS-checked" (amber dot,
// honest re-tailor nudge) — the same signal apply-kit's readiness verdict gives.
// All band/threshold logic lives in the pure, unit-tested `lib/atsReadiness`.
//
// Canonical paths (relative to repoPath, both mirror the
// reports/tier-N/{Company} - {Role}.md naming so a single (company, role)
// pair joins all three):
//   CV:   output/{Company} - {Role}.pdf
//   Prep: interview-prep/{Company} - {Role}.md
//
// Add Draft (and any future artifacts) here in one place; every consumer
// surface picks them up automatically.
export function FilesStrip({ company, role, size = 'md', className }: FilesStripProps) {
  const repoPath = useAppStore(s => s.repoPath)
  // The real tailored-CV path, resolved by globbing output/ for the company's
  // `cv-…` file (the name pdf mode actually writes). Falls back to the legacy
  // `{Company} - {Role}.pdf` path if that's all that's on disk. Null = no CV.
  const [cvPath, setCvPath] = useState<string | null>(null)
  const [prepExists, setPrepExists] = useState(false)
  const [ats, setAts] = useState<AtsReadiness | null>(null)

  const legacyCvPath = `output/${company} - ${role}.pdf`
  // The name as written, or as cleaned the way report files are named
  // (lib/reportMatch: no parentheses etc.); the first one on disk wins.
  const [prepPath, setPrepPath] = useState(`interview-prep/${company} - ${role}.md`)

  useEffect(() => {
    let alive = true
    const candidates = mirroredPathCandidates('interview-prep', company, role)
    void (async () => {
      for (const p of candidates) {
        if (await ipc.fileExists(p)) {
          if (alive) { setPrepPath(p); setPrepExists(true) }
          return
        }
      }
      if (alive) { setPrepPath(candidates[0]); setPrepExists(false) }
    })()
    return () => { alive = false }
  }, [company, role])

  // One output/ listing resolves both the CV presence AND its ATS readiness, so
  // the two can never disagree. pdf mode writes the CV as
  // `cv-{candidate}-{company}-{date}.{pdf,html}` and the coverage sidecar as the
  // `.ats.json` twin — both keyed by an embedded company token (candidate + date
  // vary, so we glob rather than reconstruct an exact name). All resilient to an
  // absent output/ dir or missing sidecar: presence falls back to the legacy
  // path, readiness falls through to 'absent' / 'unchecked'.
  useEffect(() => {
    let alive = true
    ipc.listDir('output').then(async (raw) => {
      const files = Array.isArray(raw) ? raw : []
      const cvFile = findCvFile(company, files, role)
      const sidecar = findCvSidecar(company, files, role)
      const text = sidecar ? await ipc.readFile(`output/${sidecar}`) : null
      if (!alive) return
      let cvFound = !!cvFile
      if (cvFile) {
        setCvPath(`output/${cvFile}`)
      } else {
        // No globbed cv-… file. Fall back to the legacy per-(company,role) path.
        const legacy = await ipc.fileExists(legacyCvPath)
        if (!alive) return
        cvFound = legacy
        setCvPath(legacy ? legacyCvPath : null)
      }
      // Readiness keys off CV existence, not the sidecar: a CV present without a
      // sidecar is honestly 'unchecked' (apply-kit's stale → re-tailor), not
      // 'absent'. 'absent' means no tailored CV at all.
      setAts(readinessFromInputs(cvFound, text))
    }).catch(() => { if (alive) { setCvPath(null); setAts(null) } })
    return () => { alive = false }
  }, [company, role, legacyCvPath])

  const open = (relPath: string) => {
    if (!repoPath) return
    // Main resolves the path like fs:read (through the data root, so a CV in
    // private/output/ or the demo opens) and hands it to the default app for
    // its extension (Preview for PDFs, etc).
    void ipc.openFile(relPath)
  }

  return (
    <div className={clsx('inline-flex items-center gap-1', className)}>
      <FileIcon
        icon={FileText}
        label="Tailored CV"
        exists={!!cvPath}
        onClick={() => cvPath && open(cvPath)}
        size={size}
        ats={ats}
      />
      <FileIcon icon={BookOpen} label="Application prep" exists={prepExists} onClick={() => open(prepPath)} size={size} />
    </div>
  )
}

// Map an ATS tone token → the badge's surface/text classes. Tokens only — no new
// colors. 'accent' is the readiness floor (galaxy violet, the brand action
// color); success/warning are the semantic outcome hues from DESIGN-meta.
const ATS_BADGE_CLASS: Record<AtsReadiness['tone'], string> = {
  success: 'bg-success text-white',
  accent:  'bg-accent text-white',
  warning: 'bg-warning text-text-1',
  muted:   'bg-bg-elevated text-text-4',
}

function FileIcon({
  icon: Icon, label, exists, onClick, size, ats,
}: {
  icon: React.ElementType
  label: string
  exists: boolean
  onClick: () => void
  size: 'sm' | 'md'
  // Only the CV icon receives ATS readiness; the prep icon leaves it undefined.
  ats?: AtsReadiness | null
}) {
  // Both sizes share the 24px control square; `size` only nudges the glyph.
  const iconN = size === 'sm' ? 12 : 13

  // The badge only renders when there's a coverage signal worth showing — a CV
  // that's been ATS-measured (strong/ok/low) or a CV present-but-unchecked.
  // 'absent' (no tailored CV at all) shows nothing; the dashed outline square
  // below already conveys "not generated yet".
  const showBadge = !!ats && ats.verdict !== 'absent'
  // For measured coverage we show the rounded %; for an unchecked CV there's no
  // number, so we render a bare dot so the user still sees "present but
  // unverified".
  const badgeText = ats?.coveragePct != null ? `${ats.coveragePct}` : ''

  if (!exists) {
    return (
      <Tip label={`${label}: not generated yet`}>
        <span
          role="img"
          className="inline-flex items-center justify-center w-6 h-6 rounded border border-dashed border-border-default text-text-4 opacity-60 select-none"
          aria-label={`${label}: not generated yet`}
        >
          <Icon size={iconN} aria-hidden />
        </span>
      </Tip>
    )
  }

  // Title folds the file action and (when present) the ATS readiness into one
  // honest hover string, e.g. "Tailored CV — open · ATS coverage 82% — strong".
  const what = label.charAt(0).toLowerCase() + label.slice(1)
  const title = ats && ats.verdict !== 'absent'
    ? `Open ${what} · ${ats.label}`
    : `Open ${what}`

  return (
    <Tip label={title}>
    <button
      type="button"
      onClick={(e) => { e.stopPropagation(); onClick() }}
      className="btn btn-tinted btn-xs btn-icon relative"
      aria-label={title}
    >
      <Icon size={iconN} aria-hidden />
      {showBadge && ats && (
        <span
          className={clsx(
            'absolute -top-1.5 -right-1.5 inline-flex items-center justify-center',
            'rounded-pill ring-2 ring-bg-base select-none',
            'text-micro leading-none tabular-nums',
            ATS_BADGE_CLASS[ats.tone],
            // A measured % needs width for up to 3 digits; an unchecked CV has no
            // number, so it collapses to a compact status dot.
            badgeText !== '' ? 'min-w-[14px] h-[14px] px-[3px]' : 'w-2 h-2',
          )}
          aria-hidden="true"
        >
          {badgeText}
        </span>
      )}
    </button>
    </Tip>
  )
}
