'use client'

import { useEffect, useRef, useState } from 'react'
import { Command } from 'cmdk'
import { useDataStore } from '@/store/data'
import { useNavStore } from '@/store/nav'
import { onAppCommand } from '@/lib/appCommands'
import {
  Search, Database, FileText,
  TrendingUp, Activity, Settings, Map, Briefcase, Plus, Building2, Sun, Users, Scale, Waypoints, ArrowRightLeft, User, Mail,
} from 'lucide-react'
import { useAddListingStore } from '@/store/addListing'
import { useProfilesStore } from '@/store/profiles'
import { useAppStore } from '@/store/app'
import { isViewEnabled } from '@/lib/features'
import { switchTargets } from '@/lib/profiles'
import { toCompanySlug } from '@/components/shared/CompanyLink'

// One look for every palette row: 34px, 8px radius, accent wash when
// selected, the icon taking the accent with it. A long label truncates.
// No colour transition: arrow keys move the selection many times a second
// and the wash should follow the key, not trail it.
const ITEM_CLS =
  'group flex items-center gap-2.5 h-[34px] px-2.5 rounded cursor-default text-body text-text-2 select-none ' +
  'data-[selected=true]:bg-accent-soft data-[selected=true]:text-text-1'
const ICON_CLS = 'shrink-0 text-text-3 group-data-[selected=true]:text-accent-text'

function ItemLabel({ children }: { children: React.ReactNode }) {
  return <span className="min-w-0 truncate">{children}</span>
}

// Group heading: a sentence-case `.label`.
function GroupHeading({ children }: { children: React.ReactNode }) {
  return <span className="label block px-2.5 pt-2 pb-1">{children}</span>
}

export function CmdK() {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  // Where focus was before the palette opened, so closing hands it back.
  const returnFocus = useRef<HTMLElement | null>(null)
  // Read before the palette mounts: once open, its input already has focus.
  const rememberFocus = () => {
    const el = document.activeElement
    returnFocus.current = el instanceof HTMLElement && el !== document.body ? el : null
  }

  // View › Command Palette… (⌘K) in the menu bar; the menu's accelerator
  // takes the keystroke before the page sees it.
  useEffect(() => onAppCommand('palette', () => setOpen(o => { if (!o) rememberFocus(); return true })), [])
  const scoreHistory = useDataStore(s => s.scoreHistory)
  const scouting = useDataStore(s => s.scouting)
  const navigate = useNavStore(s => s.navigate)
  // Non-active profiles become "Switch to profile: …" commands. Empty on
  // pre-migration repos, so the group hides itself.
  const profiles = useProfilesStore(s => s.profiles)
  const profileTargets = switchTargets(profiles)
  const features = useAppStore(s => s.features)

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'k' && (e.metaKey || e.ctrlKey)) {
        e.preventDefault()
        setOpen(o => { if (!o) rememberFocus(); return !o })
      }
    }
    document.addEventListener('keydown', handler)
    return () => document.removeEventListener('keydown', handler)
  }, [])

  // Opens at once, with no entrance (DESIGN-meta § 9: used a hundred times a
  // day). A fresh query every time; focus goes back where it came from.
  useEffect(() => {
    if (open) { setQuery(''); return }
    const el = returnFocus.current
    returnFocus.current = null
    if (el?.isConnected) el.focus({ preventScroll: true })
  }, [open])

  // Escape closes the palette and nothing under it; Tab stays in the input
  // (the rows are reached with the arrow keys).
  const onPanelKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      setOpen(false)
    } else if (e.key === 'Tab') {
      e.preventDefault()
    }
  }

  // `tab` targets a sub-tab inside the destination view (Outreach › Network,
  // Trends › Score Trend, Settings sections) via the nav store's one-shot
  // viewTab request.
  const go = (view: Parameters<typeof navigate>[0], filter?: string, tab?: string) => {
    navigate(view, filter, '', tab)
    setOpen(false)
  }

  // Companies open their dossier — the per-company view with aggregate
  // stats, application status, and the roles table. navigate('company', …)
  // keeps it inside the AppShell (a real /company route navigation would
  // full-reload and reset nav state under static export).
  const goCompany = (company: string) => {
    navigate('company', '', toCompanySlug(company))
    setOpen(false)
  }

  const companies = [...new Set([
    ...scoreHistory.map(s => s.company),
    ...scouting.map(s => s.company),
  ])].sort()

  // Typing searches every company; the idle list shows the first fifteen.
  const shownCompanies = query.trim() ? companies : companies.slice(0, 15)

  return open ? (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center pt-[20vh] px-6 bg-scrim/10"
      onMouseDown={e => { if (e.target === e.currentTarget) setOpen(false) }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Command palette"
        className="w-[600px] max-w-full bg-bg-base border border-border-default rounded-xl shadow-lift overflow-hidden"
        onKeyDown={onPanelKeyDown}
      >
        <Command className="text-body" label="Command palette">
          <div className="flex items-center gap-2.5 h-11 px-4 border-b border-border-default">
            <Search size={15} className="text-text-3 shrink-0" aria-hidden />
            <Command.Input
              autoFocus
              value={query}
              onValueChange={setQuery}
              placeholder="Search companies, views, actions…"
              className="flex-1 min-w-0 h-full border-0 bg-transparent outline-none text-body text-text-1 placeholder:text-text-4"
            />
            <kbd className="kbd shrink-0">Esc</kbd>
          </div>

          <Command.List className="max-h-80 overflow-y-auto overscroll-contain p-1.5 scroll-py-1.5">
            <Command.Empty className="px-2.5 py-6 text-center text-label text-text-3 truncate">
              Nothing matches “{query.trim()}”
            </Command.Empty>

            <Command.Group heading={<GroupHeading>Navigate</GroupHeading>}>
              {/* Former standalone views kept as entries targeting their new
                  sub-tab home, so muscle-memory searches still land right:
                  Network → Outreach › Network. Configuration's editor
                  sections live under Settings. */}
              {([
                { view: 'scouting', label: 'Scout',    icon: Map        },
                { view: 'applying', label: 'Applying', icon: Briefcase  },
                { view: 'outreach', label: 'Outreach', icon: Users      },
                { view: 'offers',   label: 'Offers',   icon: Scale      },
                { view: 'outreach', label: 'Network',  icon: Waypoints, tab: 'network' },
                { view: 'database', label: 'Database', icon: Database   },
                { view: 'reports',  label: 'Reports',  icon: FileText   },
                { view: 'trends',   label: 'Trends',   icon: TrendingUp },
                { view: 'scan',     label: 'Activity', icon: Activity   },
                { view: 'settings', label: 'Settings', icon: Settings   },
                { view: 'profile',  label: 'Profile',  icon: User       },
                { view: 'messages', label: 'Messages', icon: Mail       },
              ] as const)
                // Deactivated features drop their entries (isViewEnabled).
                .filter(({ view }) => isViewEnabled(view, features))
                .map(({ view, label, icon: Icon, ...rest }) => (
                <Command.Item
                  key={label}
                  value={label}
                  onSelect={() => go(view, '', 'tab' in rest ? rest.tab : undefined)}
                  className={ITEM_CLS}
                >
                  <Icon size={14} className={ICON_CLS} aria-hidden />
                  <ItemLabel>{label}</ItemLabel>
                </Command.Item>
              ))}
            </Command.Group>

            <Command.Group heading={<GroupHeading>Actions</GroupHeading>}>
              <Command.Item
                value="add listing url paste evaluate"
                onSelect={() => {
                  useAddListingStore.getState().show()
                  setOpen(false)
                }}
                className={ITEM_CLS}
              >
                <Plus size={14} className={ICON_CLS} aria-hidden />
                <ItemLabel>Add listing…</ItemLabel>
              </Command.Item>
              <Command.Item
                value="log a touch outreach contact nudge"
                onSelect={() => go('outreach')}
                className={ITEM_CLS}
              >
                <Users size={14} className={ICON_CLS} aria-hidden />
                <ItemLabel>Log outreach touch</ItemLabel>
              </Command.Item>
              <Command.Item
                value="open activity"
                onSelect={() => go('scan')}
                className={ITEM_CLS}
              >
                <Activity size={14} className={ICON_CLS} aria-hidden />
                <ItemLabel>Open Activity</ItemLabel>
              </Command.Item>
            </Command.Group>

            {profileTargets.length > 0 && (
              <Command.Group heading={<GroupHeading>Profiles</GroupHeading>}>
                {profileTargets.map(p => (
                  <Command.Item
                    key={p.slug}
                    value={`switch to profile ${p.label} ${p.slug}`}
                    onSelect={() => {
                      // Guard refusals surface in the sidebar switcher popover
                      // and the Settings profiles section (lastFailure).
                      void useProfilesStore.getState().switchTo(p.slug)
                      setOpen(false)
                    }}
                    className={ITEM_CLS}
                  >
                    <ArrowRightLeft size={14} className={ICON_CLS} aria-hidden />
                    <ItemLabel>Switch to profile: {p.label || p.slug}</ItemLabel>
                  </Command.Item>
                ))}
              </Command.Group>
            )}

            {companies.length > 0 && (
              <Command.Group heading={<GroupHeading>Companies</GroupHeading>}>
                {shownCompanies.map(company => (
                  <Command.Item
                    key={company}
                    value={company}
                    onSelect={() => goCompany(company)}
                    className={ITEM_CLS}
                  >
                    <Building2 size={14} className={ICON_CLS} aria-hidden />
                    <ItemLabel>{company}</ItemLabel>
                  </Command.Item>
                ))}
              </Command.Group>
            )}
          </Command.List>
        </Command>
      </div>
    </div>
  ) : null
}
