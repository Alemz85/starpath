// triage-config.mjs — turn the user's parsed profile.yml + portals.yml into
// the company options triage-core's triagePending() takes. Shared by
// scripts/triage-pipeline.mjs and scripts/daily-brief.mjs so both rank the
// inbox the same way. Pure: callers read and parse the files.
//
//   profile.yml  calibration.dream_companies      → dreamCompanies (with the
//                lower tier, as `priority: lower`)
//                calibration.brand_affinity_companies → affinityCompanies
//                triage.weights                   → weights (DEFAULT_WEIGHTS keys only)
//                triage.per_company_cap           → perCompanyCap
//   portals.yml  tracked_companies[].brand        → companyBrands

import { companyName, dreamCompanies as dreams } from './calibration.mjs'
import { DEFAULT_WEIGHTS, buildCompanyBrands } from './triage-core.mjs'

/**
 * @param {{ profile?: object|null, portals?: object|null }} parsed  yaml.load() results
 * @returns {{ dreamCompanies, affinityCompanies, companyBrands, weights, perCompanyCap?, warnings: string[] }}
 */
export function triageOptsFromConfig({ profile, portals } = {}) {
  const warnings = []
  const p = profile ?? {}

  const lower = p?.calibration?.lower_tier_dream_companies
  const dreamCompanies = [
    ...dreams(p).map(d => ({ priority: 'top', ...d })),
    ...(Array.isArray(lower) ? lower : []).map(d => ({ name: companyName(d), priority: 'lower' })).filter(d => d.name),
  ]
  const affinity = p?.calibration?.brand_affinity_companies
  const affinityCompanies = Array.isArray(affinity) ? affinity : []

  const weights = {}
  for (const [key, value] of Object.entries(p?.triage?.weights ?? {})) {
    if (!(key in DEFAULT_WEIGHTS)) warnings.push(`triage.weights.${key} is not a triage weight; ignored`)
    else if (typeof value !== 'number' || !Number.isFinite(value)) warnings.push(`triage.weights.${key} must be a number; ignored`)
    else weights[key] = value
  }

  const out = {
    dreamCompanies,
    affinityCompanies,
    companyBrands: buildCompanyBrands(portals?.tracked_companies),
    weights,
    warnings,
  }
  const cap = p?.triage?.per_company_cap
  if (cap != null) {
    if (Number.isInteger(cap) && cap >= 0) out.perCompanyCap = cap
    else warnings.push('triage.per_company_cap must be a whole number (0 = off); ignored')
  }
  return out
}
