// atsReadiness.ts — derive a CV's ATS-tailoring readiness in the renderer.
//
// The backend `apply-kit` mode already knows whether a tailored CV is *actually*
// ATS-checked or just "a PDF that exists": pdf mode persists the measured keyword
// coverage to a sidecar (`output/cv-…-{date}.ats.json`) next to the CV, and
// `scripts/lib/apply-kit-core.mjs` reads it to downgrade an un-tailored CV to
// "stale → re-tailor". The cockpit previously showed CV presence as a single
// binary icon, so a freshly-tailored 82%-coverage CV looked identical to a stale
// PDF nobody re-ran against this JD. This module is the renderer-side mirror of
// that readiness logic so the "is this ready to send?" surface reflects tailoring
// *quality*, not just file existence.
//
// It is intentionally a re-implementation, not an import: the apply-kit core is a
// `.mjs` Node module under `scripts/` that the bundled renderer can't reach. The
// thresholds and field tolerances here are kept in lockstep with
// `scripts/lib/apply-kit-core.mjs` (parseAtsSidecar / cvCheck) and the verdict
// bands with `scripts/ats-coverage.mjs` — change them together. Pure functions on
// strings/objects only, so they're unit-tested with zero deps.

// ─── Thresholds (mirror the backend — keep in lockstep) ───────────────────────

// cvCheck in apply-kit-core treats coverage < 0.10 as "stale" (low) and an
// un-checked CV (no parsable sidecar) as "stale" too. ats-coverage.mjs labels
// uses the same bands (ATS_STRONG_PCT / ATS_OK_PCT in lib/ats-keywords.mjs):
// three live bands for the badge: strong ≥ 0.35, ok ≥ 0.10 (the readiness floor),
// low < 0.10. A hand-tailored one-page CV really scores 10-40%.
export const ATS_STRONG = 0.35
export const ATS_OK = 0.1

export type AtsVerdict = 'strong' | 'ok' | 'low' | 'unchecked' | 'absent'

export interface AtsFacts {
  // Whether a tailored CV file was found for this listing at all.
  exists: boolean
  // Whether a parsable coverage sidecar accompanied it.
  atsChecked: boolean
  // Coverage as a 0..1 fraction, present only when atsChecked.
  atsCoverage?: number
}

export interface AtsReadiness {
  verdict: AtsVerdict
  // 0..100 integer for display, or null when unknown (no CV / no sidecar).
  coveragePct: number | null
  // Short human label for tooltips / chips.
  label: string
  // Maps to a design tone token the UI picks a color from. 'success' = strong,
  // 'accent' = ok (ready floor), 'warning' = low/unchecked, 'muted' = absent.
  tone: 'success' | 'accent' | 'warning' | 'muted'
  // True when the CV exists but is stale (un-checked or below the ready floor),
  // i.e. a re-tailor would improve it. Mirrors apply-kit's "stale" state.
  needsRetailor: boolean
}

// Coerce a coverage value that may arrive as a 0..1 fraction (0.82) or a 0..100
// percentage (82) into a 0..1 fraction. Anything > 1 is treated as a percent.
// Returns null for non-finite / out-of-range input. (Mirror of
// normalizeCoverageFraction in apply-kit-core.)
export function normalizeCoverageFraction(v: unknown): number | null {
  let n = v
  if (typeof n === 'string' && n.trim() !== '') n = Number(n)
  if (typeof n !== 'number' || !Number.isFinite(n)) return null
  const frac = n > 1 ? n / 100 : n
  if (frac < 0 || frac > 1) return null
  return frac
}

// Parse the JSON text of an ATS sidecar into { atsChecked, atsCoverage }.
// Accepts the keys ats-coverage.mjs / pdf mode write: `coveragePct` (0..100),
// `coverage` (0..1 or 0..100), or `coveragePercent`. Tolerant by construction —
// a missing or malformed sidecar yields { atsChecked: false } (CV present but
// unverified), never throws. (Mirror of parseAtsSidecar in apply-kit-core.)
export function parseAtsSidecar(jsonText: string | null | undefined): {
  atsChecked: boolean
  atsCoverage?: number
} {
  if (jsonText == null || String(jsonText).trim() === '') return { atsChecked: false }
  let obj: unknown
  try {
    obj = JSON.parse(String(jsonText))
  } catch {
    return { atsChecked: false }
  }
  if (!obj || typeof obj !== 'object') return { atsChecked: false }
  const o = obj as Record<string, unknown>
  const raw =
    o.coveragePct != null ? o.coveragePct
    : o.coverage != null ? o.coverage
    : o.coveragePercent != null ? o.coveragePercent
    : null
  const frac = normalizeCoverageFraction(raw)
  if (frac == null) return { atsChecked: false }
  return { atsChecked: true, atsCoverage: Math.round(frac * 100) / 100 }
}

// Words of a company, role or filename: lowercase ASCII, one space between.
function words(s: string): string {
  return String(s || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
}

// Given a listing and a flat list of filenames in output/, pick the newest ATS
// sidecar for it (`cv-{candidate}-{company}[-{role}]-{date}.ats.json`), matched
// like findCvFile. Returns null when none.
export function findCvSidecar(company: string, files: string[], role = ''): string | null {
  return pickNewest(company, role, files, /^cv-.*\.ats\.json$/i)
}

// Given a listing and a flat list of output/ filenames, pick the newest
// tailored-CV file (`cv-{candidate}-{company}[-{role}]-{date}.{pdf,html}`) — the
// exact resolution apply-kit's CLI uses (apply-kit-core › pickCvFile). This is
// the *real* CV presence test: the cockpit historically looked for
// `output/{Company} - {Role}.pdf`, which pdf mode never writes, so the CV icon
// read as "absent" for genuinely tailored CVs. Prefer the PDF over the HTML twin
// when both exist for the same date. Returns null when none.
export function findCvFile(company: string, files: string[], role = ''): string | null {
  return pickNewest(company, role, files, /^cv-.*\.(pdf|html)$/i)
}

// Shared resolver. The company must match as whole words (a short name is often
// inside a longer one). A file naming this role wins, one naming another role is
// never used, and one naming no role is the fallback; then the newest date, the
// .pdf after its .html twin.
function pickNewest(company: string, role: string, files: string[], pattern: RegExp): string | null {
  const co = words(company)
  const ro = words(role)
  if (!co) return null
  const found: { file: string; date: string; rank: number }[] = []
  for (const file of Array.isArray(files) ? files : []) {
    if (!pattern.test(file)) continue
    const date = /(\d{4}-\d{2}-\d{2})(?=\.)/.exec(file)?.[1] ?? ''
    const stem = ` ${words(file.replace(/(\.ats)?\.[a-z]+$/i, '').replace(date, ''))} `
    const at = stem.indexOf(` ${co} `)
    if (at === -1) continue
    const fileRole = words(stem.slice(at + co.length + 2).replace(/\b(canva|final|draft|v\d+)\b/g, ' '))
    let rank = 1
    if (ro && fileRole) {
      const wanted = ro.split(' ')
      if (fileRole === ro) rank = 3
      else if (fileRole.split(' ').every((w) => wanted.includes(w))) rank = 2 // a shortened title
      else continue
    }
    found.push({ file, date, rank })
  }
  found.sort((a, b) => a.rank - b.rank || (a.date < b.date ? -1 : a.date > b.date ? 1 : a.file < b.file ? -1 : 1))
  return found.length ? found[found.length - 1].file : null
}

// Fold the resolved facts into a single verdict + display payload. This is the
// renderer mirror of cvCheck's CV branch in apply-kit-core:
//   no CV               → 'absent'  (nothing tailored yet)
//   CV, no sidecar      → 'unchecked' (present but ATS-unverified → re-tailor)
//   CV, coverage < 0.10 → 'low'     (tailored but weak → re-tailor)
//   CV, 0.10..<0.35     → 'ok'      (clears the readiness floor)
//   CV, coverage ≥ 0.35 → 'strong'  (well-tailored)
export function atsReadiness(facts: AtsFacts): AtsReadiness {
  if (!facts.exists) {
    return {
      verdict: 'absent',
      coveragePct: null,
      label: 'No tailored CV yet',
      tone: 'muted',
      needsRetailor: false,
    }
  }
  if (!facts.atsChecked || facts.atsCoverage == null) {
    return {
      verdict: 'unchecked',
      coveragePct: null,
      label: 'CV present — not ATS-checked',
      tone: 'warning',
      needsRetailor: true,
    }
  }
  const pct = Math.round(facts.atsCoverage * 100)
  if (facts.atsCoverage >= ATS_STRONG) {
    return {
      verdict: 'strong',
      coveragePct: pct,
      label: `ATS coverage ${pct}% — strong`,
      tone: 'success',
      needsRetailor: false,
    }
  }
  if (facts.atsCoverage >= ATS_OK) {
    return {
      verdict: 'ok',
      coveragePct: pct,
      label: `ATS coverage ${pct}% — ready`,
      tone: 'accent',
      needsRetailor: false,
    }
  }
  return {
    verdict: 'low',
    coveragePct: pct,
    label: `ATS coverage ${pct}% — low, re-tailor`,
    tone: 'warning',
    needsRetailor: true,
  }
}

// Convenience: resolve readiness straight from raw inputs (CV existence + the
// sidecar's JSON text). Keeps the React side a one-liner and the whole chain
// unit-tested. `sidecarText === null` means "no sidecar on disk".
export function readinessFromInputs(
  cvExists: boolean,
  sidecarText: string | null,
): AtsReadiness {
  if (!cvExists) return atsReadiness({ exists: false, atsChecked: false })
  const parsed = parseAtsSidecar(sidecarText)
  return atsReadiness({
    exists: true,
    atsChecked: parsed.atsChecked,
    atsCoverage: parsed.atsCoverage,
  })
}
