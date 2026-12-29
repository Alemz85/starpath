#!/usr/bin/env node
/**
 * app-meta.mjs — referral, timing and dated notes per application
 * (application-meta.yml beside data/applications.md; logic in
 * scripts/lib/app-meta.mjs, which the app's detail view also uses).
 *
 * Usage:
 *   node scripts/app-meta.mjs show <num> [--json]
 *   node scripts/app-meta.mjs list [--json]
 *   node scripts/app-meta.mjs set-referral <num> --by "Jordan P." [--contact 3] [--date YYYY-MM-DD]
 *   node scripts/app-meta.mjs clear-referral <num>
 *   node scripts/app-meta.mjs set-dates <num> [--applied YYYY-MM-DD] [--closed YYYY-MM-DD] [--outcome YYYY-MM-DD]
 *                                              (pass "" to clear one)
 *   node scripts/app-meta.mjs add-note <num> "…" [--date YYYY-MM-DD]
 *   node scripts/app-meta.mjs remove-note <num> <index>   (index as shown by `show`, from 1)
 *
 * --contact is the row number in data/network.md. A note's date defaults to
 * today. Paths resolve through the data root (CAREER_OPS_ROOT, then
 * STARPATH_DATA / private/ / this checkout).
 */

import { join } from 'node:path'
import { dataRootFor, repoRootFrom } from './lib/data-root.mjs'
import { findEntry, metaPathFor, readMetaResult, resolveApp, updateMeta } from './lib/app-meta.mjs'

const argv = process.argv.slice(2)
const VALUE_FLAGS = new Set(['--by', '--contact', '--date', '--applied', '--closed', '--outcome'])
const has = (name) => argv.includes(name)
const flag = (name) => {
  const i = argv.indexOf(name)
  return i === -1 ? undefined : argv[i + 1]
}
const positional = argv.filter((a, i) => !a.startsWith('--') && !VALUE_FLAGS.has(argv[i - 1]))
const JSON_OUT = has('--json')

const REPO = repoRootFrom(import.meta.url)
const ROOT = process.env.CAREER_OPS_ROOT || dataRootFor(REPO)
const appsFile = join(ROOT, 'data/applications.md')

function usage(msg) {
  if (msg) console.error(`error: ${msg}`)
  console.error('usage: node scripts/app-meta.mjs show <num> | list | set-referral <num> --by "…" [--contact N] [--date D] | clear-referral <num> | set-dates <num> [--applied D] [--closed D] [--outcome D] | add-note <num> "…" [--date D] | remove-note <num> <index>')
  process.exit(1)
}

function numArg(v) {
  const n = Number(v)
  if (!Number.isInteger(n) || n <= 0) usage(`"${v ?? ''}" is not an application number`)
  return n
}

function render(app, entry) {
  const lines = [`#${app.num} ${app.company} — ${app.role}`]
  if (!entry) return [...lines, '  (no referral, dates or notes)'].join('\n')
  const r = entry.referral
  if (r) {
    const who = [r.by, r.contact != null ? `network #${r.contact}` : ''].filter(Boolean).join(', ')
    lines.push(`  Referral: ${who}${r.date ? ` (submitted ${r.date})` : ''}`)
  } else lines.push('  Referral: none (cold)')
  if (entry.applied_at) lines.push(`  Applied: ${entry.applied_at}`)
  if (entry.posting_closed_at) lines.push(`  Posting closed: ${entry.posting_closed_at}`)
  if (entry.outcome_at) lines.push(`  Outcome: ${entry.outcome_at}`)
  entry.notes.forEach((n, i) => lines.push(`  Note ${i + 1}${n.date ? ` (${n.date})` : ''}: ${n.text}`))
  return lines.join('\n')
}

/** The file's entries; a problem with the file goes to stderr and exit code 2. */
function readEntries() {
  const { entries, error } = readMetaResult(appsFile)
  if (error) {
    console.error(`error: ${error} (${metaPathFor(appsFile)})`)
    process.exitCode = 2
  }
  return { entries, error }
}

function write(num, patch) {
  const out = updateMeta({ appsFile, target: { num }, patch })
  if (JSON_OUT) return console.log(JSON.stringify(out))
  console.log(render(out.app, out.entry))
}

function main() {
  const [command, first, second] = positional
  switch (command) {
    case 'show': {
      const app = resolveApp(appsFile, { num: numArg(first) })
      const { entries, error } = readEntries()
      const entry = findEntry(entries, app)
      if (JSON_OUT) return console.log(JSON.stringify(error ? { app, entry, error } : { app, entry }))
      if (error && !entry) return
      return console.log(render(app, entry))
    }
    case 'list': {
      const { entries, error } = readEntries()
      if (JSON_OUT) return console.log(JSON.stringify(entries))
      if (error && !entries.length) return
      if (!entries.length) return console.log(`No application context yet (${metaPathFor(appsFile)}).`)
      return console.log(entries.map((e) => render(e, e)).join('\n\n'))
    }
    case 'set-referral': {
      if (flag('--by') === undefined && flag('--contact') === undefined) usage('set-referral needs --by and/or --contact')
      return write(numArg(first), { referral: { by: flag('--by') ?? '', contact: flag('--contact'), date: flag('--date') } })
    }
    case 'clear-referral':
      return write(numArg(first), { referral: null })
    case 'set-dates': {
      const patch = {}
      for (const [f, field] of [['--applied', 'applied_at'], ['--closed', 'posting_closed_at'], ['--outcome', 'outcome_at']]) {
        if (has(f)) patch[field] = flag(f) ?? ''
      }
      if (!Object.keys(patch).length) usage('set-dates needs --applied, --closed or --outcome')
      return write(numArg(first), patch)
    }
    case 'add-note': {
      if (!second) usage('add-note needs the note text')
      return write(numArg(first), { addNote: { text: second, date: flag('--date') } })
    }
    case 'remove-note': {
      const i = Number(second)
      if (!Number.isInteger(i) || i < 1) usage('remove-note needs the note number shown by `show` (from 1)')
      return write(numArg(first), { removeNote: i - 1 })
    }
    default:
      usage(command ? `unknown command "${command}"` : undefined)
  }
}

try {
  main()
} catch (e) {
  if (JSON_OUT) console.log(JSON.stringify({ ok: false, error: e.message, code: e.code ?? null }))
  else console.error(`error: ${e.message}`)
  process.exit(e.code === 'ELOCKED' ? 3 : 2)
}
