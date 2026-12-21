'use client'

import { cn } from '@/lib/utils'

// A file path on one line that, when it is too long, loses its start rather
// than its end, so the folder or file name stays visible: "…/worktrees/demo".
// The full path rides on the native title (truncated text keeps `title`,
// DESIGN-meta § 7 Tip). Mono, as paths are (§ 3).
export function PathText({ path, className }: { path: string; className?: string }) {
  return (
    <span dir="rtl" title={path} className={cn('block min-w-0 truncate text-left font-mono', className)}>
      <bdi dir="ltr">{path}</bdi>
    </span>
  )
}
