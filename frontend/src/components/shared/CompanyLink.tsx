import { useNavStore } from '@/store/nav'
// clsx, not cn(): twMerge reads the custom `text-body` size as a colour and
// would drop a caller's size class next to `text-text-1`.
import { clsx } from 'clsx'
import { Tip } from '@/components/ui/tooltip'
import { CompanyLogo } from './CompanyLogo'

export function toCompanySlug(company: string): string {
  return company.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
}

interface CompanyLinkProps {
  company: string
  size?: number
  className?: string
  showName?: boolean
}

export function CompanyLink({ company, size = 20, className = '', showName = false }: CompanyLinkProps) {
  // A plain <button> that drives the in-app nav store rather than a Next.js
  // <Link>. Under static export the AppShell decides what to render from
  // useNavStore.view, so a real route navigation would full-reload and reset
  // nav state back to the default tab. navigate('company', …) keeps us inside
  // the shell and opens the dossier in place. It stays inside the app, so the
  // pointer is the arrow (DESIGN-meta § 8a), not the hand.
  const button = (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation()
        useNavStore.getState().navigate('company', '', toCompanySlug(company))
      }}
      className={clsx(
        'group/company inline-flex items-center gap-2 min-w-0 max-w-full rounded text-left',
        showName
          ? 'font-medium text-text-1 hover:text-accent-text transition-colors duration-150 ease-quart'
          : 'hover:opacity-80 transition-opacity duration-150 ease-quart',
        className,
      )}
      // With the name showing, the native title carries the full name for a
      // truncated one; the logo alone gets a styled tip and a label instead.
      title={showName ? company : undefined}
      aria-label={showName ? undefined : `${company}, view details`}
    >
      <CompanyLogo company={company} size={size} className="shrink-0" />
      {showName && (
        <span className="truncate underline-offset-2 decoration-1 group-hover/company:underline">{company}</span>
      )}
    </button>
  )
  return showName ? button : <Tip label={`View ${company} details`}>{button}</Tip>
}
