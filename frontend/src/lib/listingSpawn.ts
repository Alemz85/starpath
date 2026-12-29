// Spawn ids for runs about one listing (Tailor CV, Prep application, Add &
// evaluate). One id per listing and job, so different listings run side by side
// and only the same job on the same listing counts as already running.
// Reports have their own (lib/reportSpawn).

import { slug } from '@/lib/entityId'
import { normalizeUrl, postingKey } from '@/lib/listingUrl'

/** `popover-modes-pdf-md--contoso--analyst--<posting>`: the posting keeps two
 *  cities of one title apart. */
export function perListingSpawnId(modeFile: string, entry: { company: string; role: string; url?: string | null }): string {
  return [`popover-${slug(modeFile)}`, slug(entry.company), slug(entry.role), slug(postingKey(entry.url))]
    .filter(Boolean).join('--')
}

export const ADD_LISTING_SPAWN_PREFIX = 'add-listing-evaluate--'

/** One id per pasted posting; tracking tags and trailing slashes don't matter. */
export function addListingSpawnId(url: string): string {
  return ADD_LISTING_SPAWN_PREFIX + slug(normalizeUrl(url))
}
