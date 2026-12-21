'use client'

import {
  BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip,
  ResponsiveContainer,
} from 'recharts'
import { Panel, Segmented } from '@/components/ui'
import { formatDay } from '@/lib/utils'
import { themeColor } from '@/lib/themes'
import { tierColor } from '@/lib/tier'
import { MATCH_HIGH } from '@/lib/scoreBands'
import { type PeriodBucket, type PeriodGranularity } from '@/lib/trendsAnalytics'

// Listings posted per period (DESIGN-meta § Charts, "Count bars"). Bars count
// distinct listings by the period they were posted (scan-history's posting
// date, else the report's `**Posted:**` date, else their first evaluation): the strong matches at the foot in the
// top-score colour (Match ≥ MATCH_HIGH, the colour a Match of 8 takes
// everywhere), the rest above, blocked ones on top in the eligibility red.
// Counts only, so nothing is gated (docs/scoring-statistical-design.md § 3.6);
// the tooltip says which date placed each bar's listings.

const STRONG_MATCH_COLOR = tierColor('T1')
const BAR_COLOR = themeColor('chart-7')
const BLOCKED_COLOR = themeColor('danger', 0.4)

const GRANULARITY_OPTIONS = [
  { value: 'week', label: 'Week' },
  { value: 'month', label: 'Month' },
] as const

// The stacked segments, foot to top. Only the topmost segment with a count
// gets the rounded cap, so every bar ends soft whatever its mix.
const STACK = ['strongMatch', 'rest', 'blocked'] as const
type StackKey = typeof STACK[number]
const BAR_RADIUS = 3

// Axis and tooltip dates in the app's day form ("7 Sep"); months keep the
// lib's "Sep 2026" / "September 2026".
const axisLabel = (b: PeriodBucket, g: PeriodGranularity) => (g === 'week' ? formatDay(b.start) : b.label)
const tooltipTitle = (b: PeriodBucket, g: PeriodGranularity) => (g === 'week' ? `Week of ${formatDay(b.start)}` : b.title)

const MONTH_LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']

// "2026-09-07" → "September 2026" (month) or "the week of September 7, 2026"
// (week), for the spoken chart description. UTC parse: ISO day, TZ-stable.
function periodInWords(start: string, granularity: PeriodGranularity): string {
  const [y, m, d] = start.split('-').map(Number)
  const month = MONTH_LONG[(m ?? 1) - 1] ?? start
  return granularity === 'month' ? `${month} ${y}` : `the week of ${month} ${d}, ${y}`
}

// A plain-sentence description of the chart for assistive tech, built from
// the same buckets the bars draw, so a screen reader gets the totals and the
// peak without the SVG.
function describeChart(buckets: PeriodBucket[], granularity: PeriodGranularity): string {
  const listings = buckets.reduce((n, b) => n + b.listings, 0)
  const strong = buckets.reduce((n, b) => n + b.strongMatch, 0)
  const blocked = buckets.reduce((n, b) => n + b.blocked, 0)
  const other = listings - strong - blocked
  const periods = `${buckets.length} ${granularity}${buckets.length === 1 ? '' : 's'}`
  const head = `Listings posted per ${granularity}: ${listings} listing${listings === 1 ? '' : 's'} over ${periods}; strong matches ${strong}, other ${other}, blocked ${blocked}.`
  if (listings === 0 || buckets.length <= 1) return head
  const peak = buckets.reduce((best, b) => (b.listings > best.listings ? b : best), buckets[0])
  return `${head} Most in ${periodInWords(peak.start, granularity)} with ${peak.listings}.`
}

export function ListingsChart({
  buckets, granularity, onGranularity,
}: {
  buckets: PeriodBucket[]
  granularity: PeriodGranularity
  onGranularity: (g: PeriodGranularity) => void
}) {
  const listings = buckets.reduce((n, b) => n + b.listings, 0)
  const postedCount = buckets.reduce((n, b) => n + b.posted, 0)
  // Bars need their segments as separate keys.
  const data = buckets.map(b => ({
    ...b,
    rest: b.listings - b.blocked - b.strongMatch,
    axis: axisLabel(b, granularity),
    heading: tooltipTitle(b, granularity),
  }))
  const description = describeChart(buckets, granularity)

  return (
    <Panel
      title={`Listings posted per ${granularity}`}
      meta={`${listings} listing${listings === 1 ? '' : 's'} over ${buckets.length} ${granularity}${buckets.length === 1 ? '' : 's'}`}
      action={
        <Segmented
          size="sm"
          ariaLabel="Bar period"
          value={granularity}
          onChange={onGranularity}
          options={GRANULARITY_OPTIONS}
        />
      }
    >
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 mb-3" aria-hidden>
        <LegendSwatch color={STRONG_MATCH_COLOR} label={`Strong match (Match ${MATCH_HIGH.toFixed(1)}+)`} />
        <LegendSwatch color={BAR_COLOR} label="Other" />
        <LegendSwatch color={BLOCKED_COLOR} label="Blocked" />
      </div>

      <div className="h-[260px]">
        <ResponsiveContainer width="100%" height="100%">
          {/* The SVG is the image: role="img" with the description as its
              name, so the axis ticks and bars inside are presentational.
              accessibilityLayer makes it focusable and lets the arrow keys
              walk the tooltip across the periods. */}
          <BarChart
            data={data}
            margin={{ top: 4, right: 4, bottom: 4, left: 0 }}
            accessibilityLayer
            role="img"
            aria-label={description}
            className="rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
          >
            <CartesianGrid stroke={themeColor('divider-soft')} vertical={false} />
            <XAxis
              dataKey="axis"
              tick={{ fill: themeColor('text-3'), fontSize: 11 }}
              tickLine={false}
              tickMargin={6}
              axisLine={{ stroke: themeColor('divider') }}
              interval="preserveStartEnd"
              minTickGap={12}
            />
            <YAxis
              allowDecimals={false}
              tick={{ fill: themeColor('text-3'), fontSize: 11 }}
              tickLine={false}
              axisLine={false}
              width={28}
            />
            <Tooltip
              content={<PeriodTooltip />}
              cursor={{ fill: themeColor('bg-elevated'), radius: 4 }}
              isAnimationActive={false}
            />
            {STACK.map(key => (
              <Bar
                key={key}
                dataKey={key}
                stackId="n"
                fill={key === 'strongMatch' ? STRONG_MATCH_COLOR : key === 'rest' ? BAR_COLOR : BLOCKED_COLOR}
                maxBarSize={36}
                isAnimationActive={false}
                shape={(props: unknown) => <StackSegment {...(props as SegmentProps)} segment={key} />}
              />
            ))}
          </BarChart>
        </ResponsiveContainer>
      </div>

      <p className="mt-2 text-micro text-text-4 max-w-[110ch] text-pretty">
        Each listing counts once, in the {granularity} it was posted
        {postedCount === listings
          ? '. '
          : postedCount === 0
            ? `: no posting dates on file, so the ${granularity} it was first evaluated. `
            : ` (${postedCount} of ${listings} have a posting date from the scans or their report; the rest use the ${granularity} they were first evaluated). `}
        Strong match means Match {MATCH_HIGH.toFixed(1)} or more and not blocked (a Strong fit, Competitive or Too early verdict).
      </p>
    </Panel>
  )
}

function LegendSwatch({ color, label }: { color: string; label: string }) {
  return (
    <span className="flex items-center gap-1.5 text-label text-text-3">
      <span className="w-2.5 h-2.5 rounded-[3px] shrink-0" style={{ background: color }} />
      {label}
    </span>
  )
}

interface SegmentProps {
  x?: number; y?: number; width?: number; height?: number; fill?: string
  payload?: Record<StackKey, number>
}

// One stacked segment. A plain rect, except the topmost non-empty segment of
// its bar, which gets a small rounded cap (the data's height is unchanged:
// the corners are cut inside the segment's own box).
function StackSegment({ x = 0, y = 0, width = 0, height = 0, fill, payload, segment }: SegmentProps & { segment: StackKey }) {
  if (height <= 0 || width <= 0) return null
  const top = [...STACK].reverse().find(k => (payload?.[k] ?? 0) > 0)
  if (top !== segment) return <rect x={x} y={y} width={width} height={height} fill={fill} />
  const r = Math.min(BAR_RADIUS, width / 2, height)
  const d = `M${x},${y + height} V${y + r} A${r},${r} 0 0 1 ${x + r},${y} H${x + width - r} A${r},${r} 0 0 1 ${x + width},${y + r} V${y + height} Z`
  return <path d={d} fill={fill} />
}

interface PeriodTooltipProps {
  active?: boolean
  payload?: Array<{ payload?: PeriodBucket & { heading?: string; rest?: number } }>
}

// The counts behind a bar, and which date placed its listings, so a bar made
// of evaluation-date fallbacks isn't read as a hiring cycle. The night bubble
// of the shared `.tip`, a little roomier for its rows.
function PeriodTooltip({ active, payload }: PeriodTooltipProps) {
  const b = payload?.[0]?.payload
  if (!active || !b) return null
  const placedBy = b.listings === 0
    ? 'Nothing posted'
    : b.evaluated === 0
      ? 'By posting date'
      : b.posted === 0
        ? 'By first evaluation (no posting dates)'
        : `${b.posted} by posting date · ${b.evaluated} by first evaluation`
  const rows: Array<{ label: string; n: number; color?: string }> = [
    { label: 'Strong match', n: b.strongMatch, color: STRONG_MATCH_COLOR },
    { label: 'Other', n: b.rest ?? b.listings - b.blocked - b.strongMatch, color: BAR_COLOR },
    ...(b.blocked > 0 ? [{ label: 'Blocked', n: b.blocked, color: BLOCKED_COLOR }] : []),
  ]
  return (
    <div className="tip px-2.5 py-2 min-w-[176px]">
      <div className="flex justify-between gap-4 mb-1.5">
        <span>{b.heading ?? b.title}</span>
        <span className="tabular-nums">{b.listings}</span>
      </div>
      <ul className="flex flex-col gap-1 tabular-nums font-normal">
        {rows.map(r => (
          <li key={r.label} className="flex justify-between gap-4">
            <span className="flex items-center gap-1.5 text-white/70">
              <span className="w-2 h-2 rounded-[2px] shrink-0 ring-1 ring-white/30" style={{ background: r.color }} aria-hidden />
              {r.label}
            </span>
            <span>{r.n}</span>
          </li>
        ))}
      </ul>
      <div className="mt-1.5 pt-1.5 border-t border-white/15 font-normal text-white/60">{placedBy}</div>
    </div>
  )
}
