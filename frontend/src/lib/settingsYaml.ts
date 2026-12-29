// List edits on the user's YAML files (profile.yml, portals.yml) for Settings.
//
// Both files are hand-edited too, so a save changes only the list items it has
// to: comments, blank lines between groups, quoting, the other fields of a
// `- name: …` entry and the indentation all stay. A save that changes nothing
// returns the text as it was. Pure string → string, no YAML library in the
// renderer.

interface ListItem {
  /** The scalar, or the `name:` of a mapping entry. */
  value: string
  /** Line range [start, end): the `- ` line and its deeper lines. */
  start: number
  end: number
}

interface ListBlock {
  /** The `key:` line. */
  keyLine: number
  /** Indentation of the items ('' when there are none). */
  indent: string | null
  items: ListItem[]
  /** `key: [a, b]`: the values sit on the key line. */
  inline: boolean
}

const indentOf = (line: string): number => line.length - line.trimStart().length
/** Blank or comment-only: never ends a block, never belongs to an item. */
const isFiller = (line: string): boolean => /^\s*(#.*)?$/.test(line)

/** One YAML scalar: quotes taken off, a trailing ` # comment` dropped. */
function scalar(raw: string): string {
  const s = raw.trim()
  const dq = /^"((?:[^"\\]|\\.)*)"/.exec(s)
  if (dq) { try { return JSON.parse(`"${dq[1]}"`) as string } catch { return dq[1] } }
  const sq = /^'((?:[^']|'')*)'/.exec(s)
  if (sq) return sq[1].replace(/''/g, "'")
  return s.replace(/(^|\s)#.*$/, '').trim()
}

const quoted = (v: string): string => JSON.stringify(v)

/** Line index of `key:` as a direct child of the block [from, to). */
function findKey(lines: string[], key: string, from: number, to: number): number {
  let level = -1
  for (let i = from; i < to; i++) {
    if (isFiller(lines[i])) continue
    if (level < 0) level = indentOf(lines[i])
    if (indentOf(lines[i]) === level && lines[i].trimStart().startsWith(`${key}:`)) return i
  }
  return -1
}

/** Where the block under the key at `line` ends (the next key at its level or above). */
function blockEnd(lines: string[], line: number, limit: number): number {
  const level = indentOf(lines[line])
  for (let i = line + 1; i < limit; i++) {
    if (isFiller(lines[i])) continue
    const ind = indentOf(lines[i])
    // A list may sit at its key's own indentation.
    if (ind < level || (ind === level && !/^\s*-(\s|$)/.test(lines[i]))) return i
  }
  return limit
}

function locate(lines: string[], path: readonly string[]): { line: number; end: number } | null {
  let from = 0
  let to = lines.length
  let line = -1
  for (const key of path) {
    line = findKey(lines, key, from, to)
    if (line < 0) return null
    to = blockEnd(lines, line, to)
    from = line + 1
  }
  return { line, end: to }
}

function readBlock(lines: string[], path: readonly string[]): ListBlock | null {
  const at = locate(lines, path)
  if (!at) return null
  const rest = lines[at.line].slice(lines[at.line].indexOf(':') + 1).trim()
  if (rest.startsWith('[')) {
    const close = rest.lastIndexOf(']')
    if (close < 0) throw new Error(`${path.join('.')} is a list over several lines in brackets; edit it in the file`)
    const items = (rest.slice(1, close).match(/"(?:[^"\\]|\\.)*"|'(?:[^']|'')*'|[^,]+/g) ?? [])
      .map(scalar).filter(Boolean)
      .map(value => ({ value, start: at.line, end: at.line + 1 }))
    return { keyLine: at.line, indent: null, items, inline: true }
  }
  let indent: string | null = null
  const items: ListItem[] = []
  for (let i = at.line + 1; i < at.end; i++) {
    const m = /^(\s*)-(\s+|$)(.*)$/.exec(lines[i])
    if (!m || (indent !== null && m[1].length !== indent.length)) continue
    indent = m[1]
    // The entry's own lines: deeper than the dash, trailing filler left out.
    let end = i + 1
    for (let j = i + 1; j < at.end; j++) {
      if (lines[j].trim() === '') continue
      if (indentOf(lines[j]) <= indent.length) break
      end = j + 1
    }
    const fields = [m[3], ...lines.slice(i + 1, end).map(l => l.trim())]
    const name = fields.map(f => /^name:\s*(.*)$/.exec(f)?.[1]).find(v => v !== undefined)
    items.push({ value: scalar(name ?? m[3]), start: i, end })
    i = end - 1
  }
  return { keyLine: at.line, indent, items, inline: false }
}

/** The list's values in file order: scalars, or each entry's `name`. */
export function readYamlList(text: string, path: readonly string[]): string[] {
  try {
    return (readBlock(text.split('\n'), path)?.items ?? []).map(i => i.value).filter(Boolean)
  } catch { return [] }
}

const sameList = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && a.every((v, i) => v === b[i])

/**
 * The text with the list at `path` holding exactly `values`, in that order.
 * Items that stay keep their lines; `render` writes the lines of a new one
 * (default: a quoted scalar). A missing list is added under its parent key.
 */
export function writeYamlList(
  text: string,
  path: readonly string[],
  values: readonly string[],
  render: (value: string, indent: string) => string[] = (v, indent) => [`${indent}- ${quoted(v)}`],
): string {
  const lines = text.split('\n')
  const block = readBlock(lines, path)
  if (!block) {
    if (values.length === 0) return text
    const added = (depth: number) => [
      ...path.slice(depth).map((k, i) => `${'  '.repeat(depth + i)}${k}:`),
      ...values.flatMap(v => render(v, '  '.repeat(path.length))),
    ]
    for (let depth = path.length - 1; depth > 0; depth--) {
      const parent = locate(lines, path.slice(0, depth))
      if (parent) {
        lines.splice(parent.line + 1, 0, ...added(depth))
        return lines.join('\n')
      }
    }
    return `${text.trimEnd()}${text.trim() ? '\n\n' : ''}${added(0).join('\n')}\n`
  }

  const { items, keyLine } = block
  if (sameList(items.map(i => i.value).filter(Boolean), values)) return text
  const keyIndent = lines[keyLine].slice(0, indentOf(lines[keyLine]))
  const indent = block.indent ?? `${keyIndent}  `
  const key = `${keyIndent}${path[path.length - 1]}:`

  if (block.inline || items.length === 0) {
    lines.splice(keyLine, 1, ...(values.length ? [key, ...values.flatMap(v => render(v, indent))] : [`${key} []`]))
    return lines.join('\n')
  }

  // Match every wanted value to an existing entry, each entry used once.
  const used = new Set<number>()
  const picked = values.map(v => {
    const i = items.findIndex((it, n) => it.value === v && !used.has(n))
    if (i >= 0) used.add(i)
    return i
  })
  const linesOf = (n: number, v: string) =>
    n >= 0 ? lines.slice(items[n].start, items[n].end) : render(v, indent)
  const kept = picked.filter(n => n >= 0)
  const inPlace = kept.every((n, i) => i === 0 || n > kept[i - 1]) && picked.every((n, i) => n >= 0 || picked.slice(i).every(x => x < 0))

  // What each old entry's lines become. In the usual case (removals, additions
  // at the end) an entry stays or goes where it is, so it keeps the comment
  // above it; a new order refills the same places in turn.
  const slots: string[][] = items.map(() => [])
  if (inPlace) {
    values.forEach((v, i) => slots[picked[i] >= 0 ? picked[i] : items.length - 1].push(...linesOf(picked[i], v)))
  } else {
    values.forEach((v, i) => slots[Math.min(i, items.length - 1)].push(...linesOf(picked[i], v)))
  }
  const out: string[] = []
  let at = 0
  items.forEach((it, n) => {
    out.push(...lines.slice(at, it.start), ...slots[n])
    at = it.end
  })
  out.push(...lines.slice(at))
  if (values.length === 0) out[keyLine] = `${key} []`
  return out.join('\n')
}

/**
 * The list to save when the file may have moved on since it was loaded: the
 * user's own additions, removals and order, applied to what is on disk now.
 */
export function mergeListEdits(loaded: readonly string[], edited: readonly string[], onDisk: readonly string[]): string[] {
  if (sameList(loaded, edited)) return [...onDisk]
  if (sameList(loaded, onDisk)) return [...edited]
  const before = new Set(loaded)
  const after = new Set(edited)
  const disk = new Set(onDisk)
  const wanted = edited.filter(v => disk.has(v) || !before.has(v))
  const newOnDisk = onDisk.filter(v => !before.has(v) && !after.has(v))
  return [...wanted, ...newOnDisk]
}

/** Read-merge-write for one list, on the file as it is on disk now. */
export function applyListEdit(
  onDisk: string, path: readonly string[], loaded: readonly string[], edited: readonly string[],
  render?: (value: string, indent: string) => string[],
): string {
  if (sameList(loaded, edited)) return onDisk
  return writeYamlList(onDisk, path, mergeListEdits(loaded, edited, readYamlList(onDisk, path)), render)
}

// ─── profile.yml ─────────────────────────────────────────────────────────────

export const PRIMARY_ROLES = ['target_roles', 'primary'] as const
export const PREFERRED_CITIES = ['location', 'preferred_cities'] as const

// The one dream-company list, the one the scorer reads. It used to sit under
// `target_roles`; a profile that never moved it is read there, and the first
// save writes it to its place.
const DREAM_COMPANIES = ['calibration', 'dream_companies'] as const
const OLD_DREAM_COMPANIES = ['target_roles', 'dream_companies'] as const

const hasList = (text: string, path: readonly string[]): boolean => locate(text.split('\n'), path) !== null

export function readDreamCompanies(text: string): string[] {
  return readYamlList(text, hasList(text, DREAM_COMPANIES) ? DREAM_COMPANIES : OLD_DREAM_COMPANIES)
}

export function applyDreamEdit(onDisk: string, loaded: readonly string[], edited: readonly string[]): string {
  if (sameList(loaded, edited)) return onDisk
  return writeYamlList(onDisk, DREAM_COMPANIES, mergeListEdits(loaded, edited, readDreamCompanies(onDisk)))
}

// ─── portals.yml ─────────────────────────────────────────────────────────────

export const POSITIVE_KEYWORDS = ['title_filter', 'positive'] as const
export const NEGATIVE_KEYWORDS = ['title_filter', 'negative'] as const
export const LANG_BLOCKLIST = ['lang_blocklist'] as const
const TRACKED_COMPANIES = ['tracked_companies'] as const

export interface CompanyEntry {
  name: string
  enabled: boolean
  notes: string
  careers_url: string
  /** `api` when the entry has an `api:` URL, `websearch` when it says so,
   *  `unknown` when it has neither (its probe is still running). */
  scan_method: 'api' | 'websearch' | 'unknown'
}

export function parseCompanies(text: string): CompanyEntry[] {
  const lines = text.split('\n')
  let items: ListItem[]
  try { items = readBlock(lines, TRACKED_COMPANIES)?.items ?? [] } catch { return [] }
  return items.filter(i => i.value).map(({ value: name, start, end }) => {
    const field = (key: string): string => {
      for (const l of lines.slice(start, end)) {
        const m = new RegExp(`^\\s*(?:-\\s+)?${key}:\\s*(.*)$`).exec(l)
        if (m) return scalar(m[1])
      }
      return ''
    }
    return {
      name,
      enabled: field('enabled') !== 'false',
      notes: field('notes'),
      careers_url: field('careers_url'),
      scan_method: field('api') ? 'api' : field('scan_method') === 'websearch' ? 'websearch' : 'unknown',
    }
  })
}

function setCompanyEnabled(text: string, name: string, enabled: boolean): string {
  const lines = text.split('\n')
  const block = readBlock(lines, TRACKED_COMPANIES)
  // Last entry first, so an inserted line doesn't move the ones still to do.
  for (const it of [...(block?.items ?? [])].reverse()) {
    if (it.value !== name) continue
    const at = lines.slice(it.start, it.end).findIndex(l => /^\s+enabled:/.test(l))
    if (at >= 0) lines[it.start + at] = lines[it.start + at].replace(/enabled:\s*\S*/, `enabled: ${enabled}`)
    else if (!enabled) lines.splice(it.end, 0, `${block?.indent ?? '  '}  enabled: false`)
  }
  return lines.join('\n')
}

const removeCompany = (text: string, name: string): string =>
  writeYamlList(text, TRACKED_COMPANIES, readYamlList(text, TRACKED_COMPANIES).filter(n => n !== name))

/** A placeholder entry; the company-probe run replaces it. */
export function addCompany(text: string, name: string, url: string): string {
  const names = readYamlList(text, TRACKED_COMPANIES)
  if (names.includes(name)) return text
  const domain = url.replace(/^https?:\/\//, '').split('/')[0]
  const plain = /^[\p{L}\p{N}][\p{L}\p{N} .&'()+/-]*$/u.test(name) && !/^(true|false|null|yes|no|on|off|[\d.]+)$/i.test(name)
  return writeYamlList(text, TRACKED_COMPANIES, [...names, name], (v, indent) => [
    `${indent}- name: ${plain ? v : quoted(v)}`,
    `${indent}  careers_url: ${url || '""'}`,
    `${indent}  scan_method: websearch`,
    `${indent}  scan_query: 'site:${domain} {{roles_default}}'`,
    `${indent}  notes: ""`,
    `${indent}  enabled: true`,
  ])
}

/** What the Portals form holds: its lists as loaded, or as edited. */
export interface PortalsForm {
  positive: string[]
  negative: string[]
  lang: string[]
  companies: Pick<CompanyEntry, 'name' | 'enabled'>[]
}

export function readPortalsForm(text: string): Omit<PortalsForm, 'companies'> & { companies: CompanyEntry[] } {
  return {
    positive: readYamlList(text, POSITIVE_KEYWORDS),
    negative: readYamlList(text, NEGATIVE_KEYWORDS),
    lang: readYamlList(text, LANG_BLOCKLIST),
    companies: parseCompanies(text),
  }
}

/** The user's edits (`loaded` → `edited`) applied to portals.yml as it is on
 *  disk now, so what a scan or a company probe wrote meanwhile stays. */
export function applyPortalsEdits(onDisk: string, loaded: PortalsForm, edited: PortalsForm): string {
  let u = applyListEdit(onDisk, POSITIVE_KEYWORDS, loaded.positive, edited.positive)
  u = applyListEdit(u, NEGATIVE_KEYWORDS, loaded.negative, edited.negative)
  u = applyListEdit(u, LANG_BLOCKLIST, loaded.lang, edited.lang)
  const now = new Map(edited.companies.map(c => [c.name, c.enabled]))
  for (const { name, enabled } of loaded.companies) {
    const next = now.get(name)
    if (next === undefined) u = removeCompany(u, name)
    else if (next !== enabled) u = setCompanyEnabled(u, name, next)
  }
  return u
}
