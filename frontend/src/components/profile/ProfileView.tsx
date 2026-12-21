'use client'

import { useEffect, useState, useMemo } from 'react'
import {
  MapPin, Wallet, Flame, Award, Rocket, Compass, Layers, Search, Star, Gem,
  Gamepad2, MessageSquare, Trophy, type LucideIcon,
} from 'lucide-react'
import { ipc } from '@/lib/ipc'
import { useDataStore } from '@/store/data'
import { useAppStore } from '@/store/app'
import { cn, formatDay } from '@/lib/utils'
import { TIER_COLOR } from '@/lib/tier'
import { buildHeatmap, computeStreak, badges, buildHighlights, tierHeatColor, type HeatCell } from '@/lib/profileStats'
import { PageHeader, Panel, StatStrip, Stat, Chip, TierChip, Tip } from '@/components/ui'
import { EmptyState } from '@/components/shared/EmptyState'
import { CareerConstellation } from './CareerConstellation'
import { themeColor } from '@/lib/themes'

// ─── Profile YAML helpers ────────────────────────────────────────────────────

function extract(yaml: string, key: string): string {
  return yaml.match(new RegExp(`${key}:\\s*["']?([^"'\\n]+)["']?`))?.[1]?.trim() ?? ''
}

function extractRoles(yaml: string): string[] {
  // Find the target_roles.primary (or targeting.roles) key, then read only
  // its own list: the capture ends at the next two-space key or top-level
  // comment (same bound as extractPrimaryRoles in SettingsView) and at the
  // first line that is not a list item, so it never runs on into
  // dream_companies: and picks up its `- name:` entries.
  const lines = yaml.split('\n')
  const start = lines.findIndex(l => /^\s+(primary|roles):/.test(l))
  if (start === -1) return []
  const inline = lines[start].match(/:\s*\[([^\]]*)\]/)
  if (inline) {
    return inline[1].split(',')
      .map(r => r.trim().replace(/^["']|["']$/g, '').trim())
      .filter(Boolean).slice(0, 8)
  }
  const roles: string[] = []
  for (const line of lines.slice(start + 1)) {
    if (!line.trim() || /^\s+#/.test(line)) continue   // blank / indented comment
    if (/^ {2}\w/.test(line) || /^#/.test(line)) break  // next key or top-level comment
    const m = line.match(/^\s*-\s+["']?([^"'\n\[\]]+)["']?/)
    if (!m) break                                        // not a list item
    roles.push(m[1].trim())
  }
  return roles.filter(Boolean).slice(0, 8)
}

function extractList(yaml: string, key: string): string[] {
  const idx = yaml.search(new RegExp(`^\\s+${key}:`, 'm'))
  if (idx === -1) return []
  const after = yaml.slice(idx)
  // stop at next same-level key
  const blockEnd = after.slice(key.length).search(/\n\s{0,4}\w/)
  const block = blockEnd > -1 ? after.slice(0, blockEnd + key.length) : after.slice(0, 600)
  return [...block.matchAll(/^\s+-\s+["']?([^"'\n\[\]]+)["']?/gm)]
    .map(m => m[1].trim()).filter(Boolean)
}

// ─── Loading skeleton for the identity card ──────────────────────────────────
//
// The card's own shape (48px avatar, name, headline, facts line, sentence),
// on the shared `.shimmer`, so nothing jumps when the profile arrives.

function HeroSkeleton() {
  return (
    <div aria-busy="true" aria-label="Loading profile" className="card p-5">
      <div className="flex items-start gap-4">
        <div className="w-12 h-12 rounded-full shrink-0 shimmer" aria-hidden />
        <div className="flex-1 min-w-0 pt-1 space-y-2.5" aria-hidden>
          <div className="h-4 w-40 rounded-sm shimmer" />
          <div className="h-3 w-72 rounded-sm shimmer" />
          <div className="h-3 w-48 rounded-sm shimmer" />
          <div className="h-3 w-64 rounded-sm shimmer mt-4" />
        </div>
      </div>
    </div>
  )
}

// A salary range as the app writes ranges: en dash, no spaces ("€36K–46K"),
// and the currency code only when the range carries no symbol of its own.
function formatComp(range: string, currency: string): string {
  const r = range.trim().replace(/\s*[-–—]\s*/g, '–')
  return /[€$£¥₹]|\b[A-Z]{3}\b|kr/.test(r) ? r : `${r} ${currency}`
}

// ─── Sparkline ───────────────────────────────────────────────────────────────
//
// The line stretches to the card (preserveAspectRatio none, a stroke that
// does not scale); the end dot and its value are HTML on top, so they stay
// round and on the type scale at any width.

function Sparkline({ values }: { values: number[] }) {
  if (values.length < 2) return (
    <p className="text-label text-text-3">The line starts after two scored evaluations.</p>
  )

  const W = 100; const H = 40
  const min = Math.min(...values); const max = Math.max(...values)
  const range = max - min || 1

  const pts = values.map((v, i) => ({
    x: (i / (values.length - 1)) * W,
    y: H - ((v - min) / range) * (H - 6) - 3,
  }))

  const linePath = `M${pts.map(p => `${p.x},${p.y}`).join(' L')}`
  const areaPath = `${linePath} L${W},${H} L0,${H} Z`
  const last = pts[pts.length - 1]
  const lastValue = values[values.length - 1]

  return (
    <div
      className="w-full"
      role="img"
      aria-label={`Match over the last ${values.length} evaluations, from ${values[0].toFixed(1)} to ${lastValue.toFixed(1)}; lowest ${min.toFixed(1)}, highest ${max.toFixed(1)}`}
    >
      <div className="flex items-stretch gap-3">
        <div className="flex flex-col justify-between text-micro text-text-4 tabular-nums text-right w-6 shrink-0 py-0.5" aria-hidden>
          <span>{max.toFixed(1)}</span>
          <span>{min.toFixed(1)}</span>
        </div>
        <div className="relative flex-1 min-w-0 h-20">
          <svg
            viewBox={`0 0 ${W} ${H}`}
            preserveAspectRatio="none"
            className="absolute inset-0 w-full h-full overflow-visible"
            aria-hidden="true"
            focusable="false"
          >
            <defs>
              <linearGradient id="profile-spark" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor={themeColor('accent')} stopOpacity="0.16" />
                <stop offset="100%" stopColor={themeColor('accent')} stopOpacity="0" />
              </linearGradient>
            </defs>
            <path d={areaPath} fill="url(#profile-spark)" />
            <path d={linePath} fill="none" stroke={themeColor('accent')} strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
          </svg>
          <span
            className="absolute w-2 h-2 -ml-1 -mt-1 rounded-full bg-accent ring-2 ring-bg-base"
            style={{ left: `${last.x}%`, top: `${(last.y / H) * 100}%` }}
            aria-hidden
          />
        </div>
        <div className="shrink-0 self-center text-right" aria-hidden>
          <div className="text-section text-text-1 tabular-nums">{lastValue.toFixed(1)}</div>
          <div className="text-micro text-text-4">Latest</div>
        </div>
      </div>
      <div className="flex justify-between mt-1.5 pl-9 pr-14" aria-hidden="true">
        <span className="text-micro text-text-4">Earliest</span>
        <span className="text-micro text-text-4">Most recent</span>
      </div>
    </div>
  )
}

// ─── Activity calendar ───────────────────────────────────────────────────────
//
// Thirteen weeks as columns, Sunday to Saturday as rows (buildHeatmap's
// layout), with month and weekday labels, a cell per day coloured by the
// best tier evaluated that day, and the shared tooltip on each cell. The
// figure as a whole has one spoken summary; cells are not tab stops.

const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const WEEKDAY_LABEL: Record<number, string> = { 1: 'Mon', 3: 'Wed', 5: 'Fri' }

function ActivityCalendar({ weeks, total }: { weeks: HeatCell[][]; total: number }) {
  const today = new Date().toISOString().slice(0, 10)
  const activeDays = weeks.flat().filter(c => c.count > 0).length
  // A month label over the first column whose week starts in that month; the
  // first column is labelled only when the next label is two columns away.
  const monthOf = (w: HeatCell[]) => Number(w[0]?.date.slice(5, 7)) - 1
  const months = weeks.map((w, i) => {
    if (i === 0) return monthOf(weeks[1] ?? w) !== monthOf(w) || monthOf(weeks[2] ?? w) !== monthOf(w) ? '' : MONTH_SHORT[monthOf(w)] ?? ''
    return monthOf(w) !== monthOf(weeks[i - 1]) ? MONTH_SHORT[monthOf(w)] ?? '' : ''
  })
  const grid = { gridTemplateColumns: `24px repeat(${weeks.length}, minmax(0, 1fr))` }

  return (
    <div
      role="img"
      aria-label={`Activity over the last ${weeks.length} weeks: ${total} evaluations on ${activeDays} day${activeDays === 1 ? '' : 's'}`}
    >
      <div className="grid gap-[3px] mb-1" style={grid} aria-hidden>
        <span />
        {months.map((m, i) => (
          <span key={i} className="text-micro text-text-4 whitespace-nowrap overflow-visible h-4">{m}</span>
        ))}
      </div>
      <div className="grid gap-[3px]" style={grid}>
        {Array.from({ length: 7 }, (_, day) => (
          <div key={day} className="contents">
            <span className="text-micro text-text-4 leading-none self-center" aria-hidden>{WEEKDAY_LABEL[day] ?? ''}</span>
            {weeks.map((week, wi) => {
              const cell = week[day]
              if (!cell) return <span key={wi} />
              if (cell.date > today) return <span key={wi} className="aspect-square" aria-hidden />
              const label = cell.count > 0
                ? `${formatDay(cell.date)} · ${cell.count} evaluation${cell.count === 1 ? '' : 's'}, best ${cell.bestTier || 'T4'}`
                : `${formatDay(cell.date)} · nothing evaluated`
              return (
                <Tip key={wi} label={label}>
                  <span
                    className="aspect-square rounded-[3px]"
                    style={{ backgroundColor: tierHeatColor(cell.bestTier, cell.count) }}
                  />
                </Tip>
              )
            })}
          </div>
        ))}
      </div>
      <div className="flex items-center gap-3 mt-3 pl-[27px] flex-wrap text-micro text-text-4" aria-hidden>
        <span>Best tier that day</span>
        {[
          { color: themeColor('bg-panel'), label: 'None' },
          { color: TIER_COLOR.T4, label: 'T4' },
          { color: TIER_COLOR.T3, label: 'T3' },
          { color: TIER_COLOR.T2, label: 'T2' },
          { color: TIER_COLOR.T1, label: 'T1' },
        ].map(({ color, label }) => (
          <span key={label} className="flex items-center gap-1">
            <span className="w-2.5 h-2.5 rounded-[3px] shrink-0" style={{ backgroundColor: color }} />
            {label}
          </span>
        ))}
      </div>
    </div>
  )
}

// ─── Achievement icons ───────────────────────────────────────────────────────
//
// One lucide glyph per badge id from profileStats.badges(); unknown ids fall
// back to Award so a new badge never renders blank.

const BADGE_ICON: Record<string, LucideIcon> = {
  first:     Rocket,         // Launched
  ten:       Compass,        // Getting started
  fifty:     Layers,         // Pipeline builder
  hundred:   Search,         // Power searcher
  t1first:   Star,           // First T1
  t1five:    Gem,            // Elite finder
  applied:   Gamepad2,       // In the game
  interview: MessageSquare,  // Interview ready
  offer:     Trophy,         // Offer received
  streak:    Flame,          // 3-day streak
}

// ─── Main ─────────────────────────────────────────────────────────────────────

export function ProfileView() {
  const repoPath = useAppStore(s => s.repoPath)
  const scoreHistory = useDataStore(s => s.scoreHistory)
  const applications = useDataStore(s => s.applications)
  const [profileRaw, setProfileRaw] = useState<string | null>(null)
  const [profileLoading, setProfileLoading] = useState(true)

  useEffect(() => {
    if (!repoPath) return
    setProfileLoading(true)
    ipc.readFile('user/profile.yml').then(raw => {
      setProfileRaw(raw)
      setProfileLoading(false)
    }).catch(() => setProfileLoading(false))
  }, [repoPath])

  const profile = useMemo(() => {
    if (!profileRaw) return null
    return {
      name:      extract(profileRaw, 'full_name'),
      location:  extract(profileRaw, 'location'),
      headline:  extract(profileRaw, 'headline'),
      comp:      extract(profileRaw, 'target_range'),
      currency:  extract(profileRaw, 'currency') || 'USD',
      roles:     extractRoles(profileRaw),
      powers:    extractList(profileRaw, 'superpowers'),
    }
  }, [profileRaw])

  const stats = useMemo(() => {
    const total = scoreHistory.length
    const byTier = (t: string) => scoreHistory.filter(e => e.tier === t).length
    const t1 = byTier('T1'); const t2 = byTier('T2')
    const t3 = byTier('T3'); const t4 = byTier('T4')
    // Mean Match over scored rows (blocked rows carry no scores).
    const matchScores = scoreHistory.map(e => e.match).filter((w): w is number => w != null && Number.isFinite(w))
    const avg = matchScores.length > 0 ? matchScores.reduce((s, w) => s + w, 0) / matchScores.length : 0
    const applied    = applications.filter(a => ['Applied','Responded','Interview','Offer'].includes(a.status)).length
    const interviews = applications.filter(a => ['Interview','Offer'].includes(a.status)).length
    const streak = computeStreak(scoreHistory)
    return { total, t1, t2, t3, t4, avg, applied, interviews, streak }
  }, [scoreHistory, applications])

  const heatWeeks = useMemo(() => buildHeatmap(scoreHistory), [scoreHistory])
  const sparkValues = useMemo(() =>
    [...scoreHistory].filter(e => e.match != null).sort((a, b) => a.date.localeCompare(b.date)).slice(-20).map(e => e.match as number),
    [scoreHistory])
  const badgeList = useMemo(() => badges(scoreHistory, applications), [scoreHistory, applications])
  const highlights = useMemo(() => buildHighlights(scoreHistory), [scoreHistory])

  const initials = profile?.name
    ? profile.name.split(' ').slice(0, 2).map((n: string) => n[0]).join('').toUpperCase()
    : '?'

  // Share of all evaluations; a non-zero tier keeps a sliver of bar, a zero one none.
  const tierPct = (n: number) => stats.total > 0 && n > 0 ? Math.max(2, (n / stats.total) * 100) : 0

  const unlockedCount = badgeList.filter(b => b.unlocked).length

  return (
    <div className="flex flex-col h-full overflow-hidden">
      <PageHeader title="Profile" />

      <div className="flex-1 min-h-0 overflow-y-auto">
        <div className="max-w-column mx-auto w-full p-5 flex flex-col gap-4">

          {/* ── Identity ── */}
          {profileLoading ? (
            <HeroSkeleton />
          ) : (
            /* Identity block: avatar + who you are on the left, the T1 count on
               the right. The data panels below carry the full numerics. */
            <section aria-label="Profile summary" className="card p-5">
              <div className="flex items-start gap-4">
                <div
                  className="w-12 h-12 rounded-full bg-accent text-white text-section font-semibold flex items-center justify-center shrink-0 select-none"
                  aria-hidden="true"
                >
                  {initials}
                </div>

                <div className="flex-1 min-w-0">
                  <h2 className="text-title text-text-1 truncate" title={profile?.name || undefined}>
                    {profile?.name || 'Your name'}
                  </h2>
                  {profile?.headline && (
                    <p className="text-body text-text-3 mt-0.5 line-clamp-2 text-pretty">{profile.headline}</p>
                  )}
                  <div className="flex items-center gap-x-3 gap-y-1 mt-2 flex-wrap text-label text-text-3">
                    {profile?.location && (
                      <span className="flex items-center gap-1 min-w-0 max-w-full">
                        <MapPin size={12} className="text-text-4 shrink-0" aria-hidden="true" />
                        <span className="truncate" title={profile.location}>{profile.location}</span>
                      </span>
                    )}
                    {profile?.comp && (
                      <span className="flex items-center gap-1 tabular-nums" title="Target salary range">
                        <Wallet size={12} className="text-text-4 shrink-0" aria-hidden="true" />
                        {formatComp(profile.comp, profile.currency)}
                      </span>
                    )}
                    {stats.streak > 0 && (
                      <span
                        className="flex items-center gap-1 font-medium text-text-2"
                        aria-label={`${stats.streak}-day evaluation streak`}
                      >
                        <Flame size={12} className="text-warning-text shrink-0" aria-hidden="true" />
                        {stats.streak}-day streak
                      </span>
                    )}
                  </div>

                  {/* Activity summary sentence */}
                  {stats.total > 0 ? (
                    <p className="text-label text-text-3 mt-3 max-w-[58ch] text-pretty">
                      <span className="text-text-1 font-medium">{stats.total}</span>{' '}
                      {stats.total === 1 ? 'evaluation' : 'evaluations'}.{' '}
                      {stats.applied > 0 && (
                        <>
                          <span className="text-text-1 font-medium">{stats.applied}</span>{' '}
                          {stats.applied === 1 ? 'application' : 'applications'} sent
                          {stats.interviews > 0 ? `, ${stats.interviews} reached interviews.` : '.'}
                        </>
                      )}
                      {stats.applied === 0 && stats.avg > 0 && (
                        <>Average Match <span className="text-text-1 font-medium">{stats.avg.toFixed(1)}</span>.</>
                      )}
                    </p>
                  ) : (
                    <p className="text-label text-text-4 mt-3">No evaluations yet</p>
                  )}
                </div>

                {/* T1 figure, only when meaningful */}
                {stats.t1 > 0 && (
                  <div className="shrink-0 self-stretch flex items-center pl-5 border-l border-border-default">
                    <Stat
                      value={<span className="text-tier-1">{stats.t1}</span>}
                      label="T1 matches"
                      title="Evaluations in tier 1: the strongest fits"
                    />
                  </div>
                )}
              </div>
            </section>
          )}

          {/* ── Career constellation ── */}
          <CareerConstellation initials={initials} />

          {/* ── Zero-data state, once we know the profile loaded ── */}
          {!profileLoading && stats.total === 0 && (
            <div role="status" className="card galaxy-bg">
              <EmptyState
                title="No evaluations yet"
                hint="Run a scan or paste a job listing; your activity, tiers and highlights fill in here."
              />
            </div>
          )}

          {/* ── The rest only renders when there's data to display ── */}
          {stats.total > 0 && (
            <>
              {/* ── Activity calendar + Tier breakdown: the heatmap is coloured
                  by tier, so the two read together ── */}
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <Panel
                  title="Activity"
                  meta={`Last ${heatWeeks.length} weeks`}
                >
                  <ActivityCalendar weeks={heatWeeks} total={stats.total} />
                </Panel>

                <Panel title="Tier breakdown" meta={`${stats.total} evaluation${stats.total === 1 ? '' : 's'}`} className="flex flex-col">
                  <ul className="flex-1 flex flex-col justify-around gap-2.5" aria-label="Evaluations by tier">
                    {[
                      { tier: 'T1', n: stats.t1, bar: 'bg-tier-1' },
                      { tier: 'T2', n: stats.t2, bar: 'bg-tier-2' },
                      { tier: 'T3', n: stats.t3, bar: 'bg-tier-3' },
                      { tier: 'T4', n: stats.t4, bar: 'bg-tier-4' },
                    ].map(({ tier, n, bar }) => {
                      const share = stats.total > 0 ? Math.round((n / stats.total) * 100) : 0
                      return (
                        <li
                          key={tier}
                          aria-label={`${tier}: ${n} evaluation${n === 1 ? '' : 's'}, ${share} percent`}
                          className="flex items-center gap-2.5"
                        >
                          <TierChip tier={tier} size="sm" className="w-7 justify-center shrink-0" />
                          <div className="flex-1 h-[5px] bg-bg-elevated rounded-full overflow-hidden" aria-hidden="true">
                            <div
                              className={cn('h-full rounded-full transition-[width] duration-200 ease-quart', bar)}
                              style={{ width: `${tierPct(n)}%` }}
                            />
                          </div>
                          <span className="w-6 text-right text-label text-text-2 tabular-nums" aria-hidden="true">{n}</span>
                          <span className="w-9 text-right text-label text-text-4 tabular-nums" aria-hidden="true">{share}%</span>
                        </li>
                      )
                    })}
                  </ul>
                </Panel>
              </div>

              {/* ── Match trend ── */}
              <Panel title="Match trend" meta={sparkValues.length > 1 ? `Last ${sparkValues.length} scored evaluations` : undefined}>
                <Sparkline values={sparkValues} />
              </Panel>

              {/* ── Highlights: personal records ── */}
              {highlights && (
                <Panel title="Highlights">
                  <div role="list" aria-label="Personal records">
                    <StatStrip flat>
                      {highlights.map(h => (
                        <div key={h.label} role="listitem" className="flex-1 min-w-0 px-5 first:pl-0 last:pr-0">
                          <Stat
                            value={<span title={h.value}>{h.value}</span>}
                            label={h.label}
                            hint={<span title={h.sub}>{h.sub}</span>}
                            className="[&_.text-stat]:min-w-0 [&_.text-stat]:truncate"
                          />
                        </div>
                      ))}
                    </StatStrip>
                  </div>
                </Panel>
              )}

              {/* ── Target roles + Superpowers ── */}
              {((profile?.roles?.length ?? 0) > 0 || (profile?.powers?.length ?? 0) > 0) && (
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  {(profile?.roles?.length ?? 0) > 0 && (
                    <Panel title="Target roles">
                      <div className="flex flex-wrap gap-1.5" role="list" aria-label="Target roles">
                        {profile!.roles.map(role => (
                          <Chip key={role} role="listitem" tone="accent" size="md" className="max-w-full min-w-0" title={role}>
                            <span className="truncate">{role}</span>
                          </Chip>
                        ))}
                      </div>
                    </Panel>
                  )}
                  {(profile?.powers?.length ?? 0) > 0 && (
                    <Panel title="Superpowers">
                      <ul className="space-y-1.5" aria-label="Key superpowers">
                        {profile!.powers.slice(0, 5).map((p, i) => (
                          <li key={i} className="flex items-start gap-2 text-label text-text-2 text-pretty">
                            <span className="w-1 h-1 rounded-full bg-text-4 mt-[7px] shrink-0" aria-hidden="true" />
                            {p}
                          </li>
                        ))}
                      </ul>
                    </Panel>
                  )}
                </div>
              )}
            </>
          )}

          {/* ── Achievements: always shown (locked badges encourage engagement) ── */}
          <Panel title="Achievements" meta={`${unlockedCount} of ${badgeList.length} unlocked`}>
            <div
              className="grid grid-cols-4 gap-2 sm:grid-cols-5"
              role="list"
              aria-label={`Achievements: ${unlockedCount} of ${badgeList.length} unlocked`}
            >
              {badgeList.map(badge => {
                const Icon = BADGE_ICON[badge.id] ?? Award
                const highlight = badge.unlocked && badge.rarity !== 'common'
                return (
                  <div
                    key={badge.id}
                    role="listitem"
                    aria-label={`${badge.label}${badge.unlocked ? ' — unlocked' : ' — locked'}: ${badge.desc}`}
                    title={badge.desc}
                    className={cn(
                      'rounded border p-2.5 flex flex-col items-center gap-1.5 text-center',
                      badge.unlocked ? 'bg-bg-base border-border-default' : 'border-dashed border-border-default',
                    )}
                  >
                    <span
                      className={cn(
                        'w-7 h-7 rounded-sm flex items-center justify-center shrink-0',
                        !badge.unlocked ? 'bg-bg-elevated text-text-4'
                          : highlight ? 'bg-accent-soft text-accent-text' : 'bg-bg-elevated text-text-2',
                      )}
                      aria-hidden="true"
                    >
                      <Icon size={14} />
                    </span>
                    <span className={cn('text-micro leading-tight text-balance', badge.unlocked ? 'text-text-2' : 'text-text-4')}>
                      {badge.label}
                    </span>
                  </div>
                )
              })}
            </div>
          </Panel>

        </div>
      </div>
    </div>
  )
}
