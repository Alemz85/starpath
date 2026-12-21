'use client'

import { Component, type ReactNode } from 'react'
import { RefreshCw, RotateCw } from 'lucide-react'
import { Button, PageHeader } from '@/components/ui'
import { EmptyState } from '@/components/shared/EmptyState'

interface Props {
  children: ReactNode
  /** Human label of the guarded view — shown in the fallback copy so the
   *  user knows *which* surface broke ("The Database view ran into an error"). */
  label?: string
}

interface State {
  error: Error | null
  /** Tries since the last healthy render; a second crash offers a reload. */
  retries: number
}

// Renderer crash guard. A throw during render anywhere in a view's subtree
// would otherwise blank the entire window — React unmounts the whole tree on
// an uncaught render error. This catches it, keeps the sidebar (which lives
// OUTSIDE the boundary) alive so the user can always navigate away, and offers
// in-place recovery. Mounted with key={view} in AppShell, so simply switching
// tabs remounts a fresh boundary and clears the error.
//
// The fallback is drawn like any view: its title row (so the header line
// still meets the sidebar's), then the shared empty-state shape with one way
// forward — Try again first, Reload app once trying again has failed too.
export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null, retries: 0 }

  static getDerivedStateFromError(error: Error): Partial<State> {
    return { error }
  }

  componentDidCatch(error: Error, info: { componentStack: string }) {
    // Surface to the devtools console — the only place the stack is visible
    // since we swallow the throw for the user.
    console.error('[ErrorBoundary] view crashed:', error, info.componentStack)
  }

  reset = () => this.setState(s => ({ error: null, retries: s.retries + 1 }))

  render(): ReactNode {
    const { error, retries } = this.state
    if (!error) return this.props.children

    const { label } = this.props
    const where = label ? `The ${label} view` : 'This view'
    const action = retries === 0
      ? <Button tone="secondary" icon={<RotateCw size={13} aria-hidden />} onClick={this.reset}>Try again</Button>
      : <Button tone="secondary" icon={<RefreshCw size={13} aria-hidden />} onClick={() => window.location.reload()}>Reload app</Button>

    return (
      <div className="flex-1 min-h-0 flex flex-col">
        <PageHeader title={label ?? 'Error'} />
        <div className="flex-1 min-h-0 overflow-y-auto flex flex-col items-center justify-center p-5">
          <EmptyState
            title={`${where} ran into an error`}
            hint={retries === 0
              ? 'The rest of starpath works and your data on disk is untouched. Try the view again, or pick another one in the sidebar.'
              : 'It failed again. Reloading the app usually clears it; your data on disk is untouched.'}
            action={action}
          />
          {error.message && (
            <p
              className="-mt-6 max-w-[60ch] text-center text-label font-mono text-danger line-clamp-3 break-words select-text"
              title={error.message}
            >
              {error.message}
            </p>
          )}
        </div>
      </div>
    )
  }
}
