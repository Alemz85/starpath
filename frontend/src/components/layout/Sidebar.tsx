'use client'

import { useEffect, useMemo, useState } from 'react'
import { cn } from '@/lib/utils'
import { ipc } from '@/lib/ipc'
import { buildOutreachBoard } from '@/lib/outreachDoc'
import { useNavStore, type ViewId } from '@/store/nav'
import {
  MessageSquare,
  Map,
  Briefcase,
  Users,
  Database,
  FileText,
  TrendingUp,
  Scale,
  Search,
  Settings,
  ChevronLeft,
  Activity,
  User,
  AlertTriangle,
  Mail,
} from 'lucide-react'
import { useSpawnsStore, isAnyRunning, unackedFailureCount } from '@/store/spawns'
import { useDataStore } from '@/store/data'
import { useMessagesStore } from '@/store/messages'
import { messagesBadge } from '@/lib/messages'
import { useAppStore } from '@/store/app'
import { isViewEnabled } from '@/lib/features'
import { buildTodaySummary } from '@/lib/todayCockpit'
import { StarpathLogo } from '@/components/shared/Logos'
import { OrbitalLoader } from '@/components/ui/orbital-loader'
import { ProfileSwitcher } from '@/components/layout/ProfileSwitcher'
import { DemoBadge } from '@/components/layout/DemoBadge'
import { Tip } from '@/components/ui/tooltip'
import { sendAppCommand } from '@/lib/appCommands'

interface NavItem {
  view: ViewId
  label: string
  icon: React.ElementType
}

// Primary tabs — workflow-stage entry points. Today = the cross-pipeline
// "what should I do next?" cockpit (deadlines, follow-ups, outreach nudges,
// fresh hits), Scouting = inventory of every evaluation, Applying = active
// applications. They sit above a subtle divider in the sidebar to read as the
// "command" tier.
//
// These tabs are about the user's data state, NOT about which evaluation
// runs. There's only one evaluation mode (`modes/scouting.md`); the
// CF/AF rollup weights are controlled by `phase` (Settings/CmdK), which
// is independent from this navigation.
const PRIMARY_NAV: NavItem[] = [
  { view: 'chat',     label: 'Chat',     icon: MessageSquare },
  { view: 'scouting', label: 'Scout',    icon: Map        },
  { view: 'applying', label: 'Applying', icon: Briefcase  },
  { view: 'outreach', label: 'Outreach', icon: Users      },
]

// Secondary tabs — supporting views (data, analytics, activity).
// Several former standalone tabs now live as sub-tabs inside these views:
// Network is Outreach › Network, Score Trend is Trends › Score Trend, and
// the Configuration editor is Settings › Identity/Target Roles/Portals.
// `view: 'scan'` is the internal key (legacy from when this tab actually
// triggered scans); user-facing label is "Activity" since it now hosts
// every running spawn — scans, filter runs, tailoring, company API probes.
const SECONDARY_NAV: NavItem[] = [
  { view: 'offers',   label: 'Offers',   icon: Scale      },
  { view: 'database', label: 'Database', icon: Database   },
  { view: 'reports',  label: 'Reports',  icon: FileText   },
  { view: 'trends',   label: 'Trends',   icon: TrendingUp },
  { view: 'scan',     label: 'Activity', icon: Activity   },
]

// Messages: notes agents leave the user (scripts/messages.mjs). Sits with the
// personal items at the foot; its badge counts the open ones.
const BOTTOM_ITEMS: NavItem[] = [
  { view: 'messages', label: 'Messages', icon: Mail     },
  { view: 'profile',  label: 'Profile',  icon: User     },
  { view: 'settings', label: 'Settings', icon: Settings },
]

export function Sidebar() {
  const expanded = useNavStore(s => s.sidebarExpanded)
  const setExpanded = useNavStore(s => s.setSidebarExpanded)
  const currentView = useNavStore(s => s.view)
  const navigate = useNavStore(s => s.navigate)
  // Deactivated feature tabs (Settings › General › Features) drop off the
  // rail entirely — same rows, one filter, no layout special-casing.
  const features = useAppStore(s => s.features)
  const primaryNav = PRIMARY_NAV.filter(item => isViewEnabled(item.view, features))
  const secondaryNav = SECONDARY_NAV.filter(item => isViewEnabled(item.view, features))
  const anyRunning = useSpawnsStore(isAnyRunning)
  const failedCount = useSpawnsStore(unackedFailureCount)

  // Live status counts for the nav badges. Each count has a single,
  // unambiguous source that matches what the destination view shows:
  //   Scouting → pending URLs awaiting a filter pass (data/pipeline.md)
  //   Applying → applications still in flight
  //   Reports  → prose report files on disk (same db:reports source the
  //              Reports view counts)
  // Database is deliberately unbadged — its view dedups score-history into
  // entities, so no raw store count matches the visible row total honestly.
  const loaded = useDataStore(s => s.loaded)
  const pipeline = useDataStore(s => s.pipeline)
  const applications = useDataStore(s => s.applications)
  const scouting = useDataStore(s => s.scouting)
  const reports = useDataStore(s => s.reports)
  const messages = useMessagesStore(s => s.messages)
  const loadMessages = useMessagesStore(s => s.load)
  useEffect(() => { void loadMessages() }, [loadMessages])
  const openMessages = useMemo(() => messagesBadge(messages), [messages])

  const activeCount = applications.filter(a =>
    ['Applied', 'Responded', 'Interview', 'Offer'].includes(a.status)
  ).length

  // Today's badge = deadlines closing within the week, from the same
  // aggregation lib the Today view uses.
  const todayUrgent = buildTodaySummary(applications).urgent

  // Outreach's badge = contacts due a nudge. The log isn't in the SQLite cache
  // (it's a contacto-mode artifact), so read it off disk and recompute whenever
  // the store data shifts — the chokidar watcher bumps applications/scouting on
  // any data/* write, which is our cue the log may have changed too.
  const [outreachRaw, setOutreachRaw] = useState<string | null>(null)
  useEffect(() => {
    let cancelled = false
    ipc.readFile('data/outreach.md')
      .then(raw => { if (!cancelled) setOutreachRaw(raw) })
      .catch(() => { if (!cancelled) setOutreachRaw(null) })
    return () => { cancelled = true }
  }, [applications, scouting])
  const outreachNudges = useMemo(
    () => buildOutreachBoard(outreachRaw).filter(c => c.action === 'nudge').length,
    [outreachRaw],
  )

  // Scouting's pending count carries accent emphasis — it's the only number
  // on the rail that means "act now" (mirrors the cockpit's pending dot)
  // rather than "inventory size". Today shares that accent — both mean "act".
  const badges: Partial<Record<ViewId, { count: number; accent?: boolean }>> = {
    // Scout's badge = things to act on: listings to filter + deadlines
    // closing this week.
    scouting: { count: pipeline.length + todayUrgent, accent: true },
    applying: { count: activeCount },
    outreach: { count: outreachNudges, accent: true },
    reports:  { count: reports.length },
    // Accent (act now) only while an approval or alert is open.
    messages: openMessages,
  }

  const handleNav = (item: NavItem) => {
    navigate(item.view)
  }

  // The rail folds by animating the aside's width alone (DESIGN-meta § 9).
  // Every row keeps one layout in both forms: the icon sits at the same x,
  // the label stays in the DOM on one line and fades, and the row clips it.
  // So nothing wraps or jumps mid-fold, and reversing mid-way just carries on.
  const fade = cn('transition-opacity duration-150 ease-quart', expanded ? 'opacity-100' : 'opacity-0')

  const renderItem = (item: NavItem) => {
    const Icon = item.icon
    const showRunning = item.view === 'scan' && anyRunning
    // Failure badge yields to the running indicator — once a run stops, any
    // unacknowledged failures surface here so a background death gets noticed.
    const showFailed = item.view === 'scan' && failedCount > 0 && !showRunning
    const badge = loaded ? badges[item.view] : undefined
    const showBadge = !!badge && badge.count > 0 && !showRunning
    const active = currentView === item.view
    // The icon rail has no room for the count pill, so its tooltip carries
    // the count or the run state instead.
    const railTip = showRunning ? `${item.label} · running`
      : showFailed ? `${item.label} · ${failedCount} failed`
      : showBadge ? `${item.label} · ${badge!.count}`
      : item.label
    return (
      <Tip key={item.view} label={expanded ? null : railTip} side="right">
      <button
        onClick={() => handleNav(item)}
        aria-label={showBadge ? `${item.label}, ${badge!.count}` : item.label}
        aria-current={active ? 'page' : undefined}
        className={cn(
          'w-full flex items-center gap-2.5 px-3 h-8 rounded text-body overflow-hidden',
          'transition-colors duration-150 ease-quart',
          'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-nav-accent/70',
          active
            ? 'bg-nav-active-bg text-nav-active-text font-medium'
            : 'text-nav-muted hover:text-nav-text hover:bg-nav-hover-bg',
        )}
      >
        <span className="relative shrink-0 inline-flex">
          <Icon size={15} aria-hidden className={cn('relative', showRunning && 'text-nav-accent', showFailed && 'text-danger')} />
          {/* Running indicator — small two-ring orbital loader at the
              top-right corner of the icon, in the orbital language of the
              Activity panel and the Profile constellation. */}
          {showRunning && (
            <span className="absolute -top-1 -right-1.5 z-10" aria-hidden>
              <OrbitalLoader size={14} rings={2} strokeClass="text-nav-accent" />
            </span>
          )}
          {/* Failure badge — danger dot at the icon corner, mirroring the
              running indicator's placement, with the count so the signal
              survives the icon rail. */}
          {showFailed && (
            <span className="absolute -top-1.5 -right-1.5 z-10 min-w-[14px] h-[14px] px-1 rounded-full bg-danger text-white text-micro leading-none flex items-center justify-center tabular-nums" aria-hidden>
              {failedCount}
            </span>
          )}
          {/* Icon-rail cue for an act-now count: a still dot where the pill
              was. Only the act-now figure on a page pulses (§ 9), so the rail
              does not. Muted counts live in the tooltip. */}
          {showBadge && badge!.accent && (
            <span
              className={cn(
                'absolute -top-1 -right-1.5 w-1.5 h-1.5 rounded-full bg-nav-accent z-10 transition-opacity duration-150 ease-quart',
                expanded ? 'opacity-0' : 'opacity-100',
              )}
              aria-hidden
            />
          )}
        </span>
        <span className={cn('flex-1 min-w-0 flex items-center justify-between gap-2 whitespace-nowrap', fade)} aria-hidden={!expanded || undefined}>
          <span className="truncate">{item.label}</span>
          {showRunning ? (
            <span className="text-micro text-nav-accent">running</span>
          ) : showFailed ? (
            <span className="inline-flex items-center gap-1 text-micro text-danger">
              <AlertTriangle size={10} aria-hidden />
              {failedCount} failed
            </span>
          ) : showBadge ? (
            <span className={cn(
              'shrink-0 min-w-[18px] h-[18px] inline-flex items-center justify-center px-1.5 rounded-pill text-micro tabular-nums leading-none',
              badge!.accent
                ? 'bg-nav-count-bg text-nav-count-text'
                : 'bg-nav-hover-bg text-nav-faint border border-nav-input-border',
            )}>
              {badge!.count}
            </span>
          ) : null}
        </span>
      </button>
      </Tip>
    )
  }

  return (
    <aside
      className={cn(
        // nav-sky: the per-theme starfield / glow / constellation (globals.css).
        'nav-sky flex flex-col h-full bg-nav-bg border-r border-nav-line shrink-0 overflow-hidden',
        'transition-[width] duration-200 ease-quart',
        expanded ? 'w-[220px]' : 'w-14',
      )}
    >
      {/* Brand row. The toggle hangs from the right edge, so it rides the
          fold and lands centred in the rail (px-4 + 24px = 56px). */}
      <div className="title-bar px-4">
        <div
          className={cn('titlebar-no-drag select-none flex-1 min-w-0 flex items-center gap-1.5 overflow-hidden whitespace-nowrap', fade)}
          aria-hidden={!expanded || undefined}
        >
          <StarpathLogo size={18} />
          <span className="text-title text-nav-strong tracking-[-0.01em] leading-none">
            starpath
          </span>
        </div>
        <Tip label={expanded ? 'Collapse sidebar' : 'Expand sidebar'} side={expanded ? 'bottom' : 'right'}>
          <button
            className={cn(
              'titlebar-no-drag shrink-0 w-6 h-6 inline-flex items-center justify-center rounded text-nav-muted',
              'hover:text-nav-strong hover:bg-nav-hover-bg transition-colors duration-150 ease-quart',
              'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-nav-accent/70',
            )}
            onClick={() => setExpanded(!expanded)}
            aria-label={expanded ? 'Collapse sidebar' : 'Expand sidebar'}
            aria-expanded={expanded}
          >
            <ChevronLeft size={14} aria-hidden className={cn('transition-transform duration-200 ease-quart', !expanded && 'rotate-180')} />
          </button>
        </Tip>
      </div>

      {/* Workspace switcher — the active search profile. Renders nothing on
          pre-migration repos (no profiles/ dir) and in the demo, which shows
          its read-only badge in the same slot instead. */}
      <ProfileSwitcher expanded={expanded} />
      <DemoBadge expanded={expanded} />

      {/* Search — the same field in both forms; the rail clips it to its
          icon. Opens the ⌘K palette through the app command bus. */}
      <div className="px-2 py-2">
        <Tip label={expanded ? null : 'Search (⌘K)'} side="right">
          <button
            className={cn(
              'w-full h-8 flex items-center gap-2 px-3 rounded overflow-hidden whitespace-nowrap',
              'bg-nav-input-bg border border-nav-input-border text-nav-muted text-label',
              'hover:text-nav-text hover:border-nav-input-border-hover transition-colors duration-150 ease-quart',
              'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-nav-accent/70',
            )}
            onClick={() => sendAppCommand('palette')}
            aria-label="Search"
            aria-keyshortcuts="Meta+K"
          >
            <Search size={14} className="shrink-0 -ml-px" aria-hidden />
            <span className={cn('flex-1 min-w-0 flex items-center gap-2', fade)} aria-hidden>
              <span className="flex-1 text-left">Search…</span>
              <kbd className="kbd bg-nav-hover-bg border-nav-input-border text-nav-faint">⌘K</kbd>
            </span>
          </button>
        </Tip>
      </div>

      {/* Nav */}
      <nav className="flex-1 p-2 overflow-y-auto overflow-x-hidden" aria-label="Views">
        <div className="space-y-0.5">
          {primaryNav.map(renderItem)}
        </div>
        <div className="my-2 mx-2 border-t border-nav-line/60" aria-hidden />
        <div className="space-y-0.5">
          {secondaryNav.map(renderItem)}
        </div>
      </nav>

      {/* Bottom */}
      <div className="p-2 border-t border-nav-line space-y-0.5">
        {BOTTOM_ITEMS.map(renderItem)}
      </div>
    </aside>
  )
}
