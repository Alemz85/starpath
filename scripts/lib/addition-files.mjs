// addition-files.mjs — read and archive the TSVs in batch/*-additions/, shared
// by merge-scouting.mjs and merge-tracker.mjs.
//
// A file holds one addition per line. A line the merge could not read is never
// archived as merged: it goes to `rejected/<file>` (that line only), while the
// lines that landed go to `merged/<file>`. Fixing the line and moving the
// rejected file back therefore merges that line alone, never the good ones a
// second time. verify-pipeline.mjs warns while rejected/ holds a file.

import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'

/** Every non-blank line of the given addition files: [{ file, line, label }]. */
export function readAdditionLines(dir, files) {
  return files.flatMap((file) => {
    const lines = readFileSync(join(dir, file), 'utf-8').split(/\r?\n/)
      .map((line, i) => ({ line, n: i + 1 })).filter((l) => l.line.trim())
    return lines.map(({ line, n }) => ({ file, line, label: lines.length > 1 ? `${file} line ${n}` : file }))
  })
}

/** A free path for `file` in `dir`, so an earlier file of the same name survives. */
function freePath(dir, file) {
  let path = join(dir, file)
  for (let i = 2; existsSync(path); i++) path = join(dir, `${basename(file, '.tsv')}-${i}.tsv`)
  return path
}

/**
 * Move processed files out of the additions folder.
 * @param {string} dir the additions folder
 * @param {string[]} files the files this run read
 * @param {{file: string, line: string}[]} additionLines readAdditionLines() result
 * @param {{file: string, line: string}[]} rejected the entries of it that were refused
 * @returns {{merged: number, rejected: number}} files written to each folder
 */
export function archiveAdditions(dir, files, additionLines, rejected) {
  const out = { merged: 0, rejected: 0 }
  const [mergedDir, rejectedDir] = ['merged', 'rejected'].map((d) => join(dir, d))
  mkdirSync(mergedDir, { recursive: true })
  for (const file of files) {
    const source = join(dir, file)
    const bad = rejected.filter((r) => r.file === file)
    if (bad.length === 0) {
      renameSync(source, freePath(mergedDir, file))
      out.merged++
      continue
    }
    mkdirSync(rejectedDir, { recursive: true })
    const good = additionLines.filter((a) => a.file === file && !bad.includes(a))
    if (good.length === 0) renameSync(source, freePath(rejectedDir, file))
    else {
      writeFileSync(freePath(rejectedDir, file), bad.map((b) => b.line).join('\n') + '\n')
      writeFileSync(freePath(mergedDir, file), good.map((g) => g.line).join('\n') + '\n')
      unlinkSync(source)
      out.merged++
    }
    out.rejected++
  }
  return out
}

/** The loud end-of-run message for refused lines (empty when there are none). */
export function rejectedReport(rejected, dirLabel) {
  if (rejected.length === 0) return []
  return [
    `\n❌ ${rejected.length} addition line${rejected.length === 1 ? ' was' : 's were'} NOT merged:`,
    ...rejected.map((r) => `   ${r.label}: ${r.reason}`),
    `   Kept in ${dirLabel}/rejected/. Fix the line, move the file back to ${dirLabel}/ and run the merge again.`,
  ]
}

/** The `.tsv` files waiting in <dir>/rejected/. */
export function rejectedFiles(dir) {
  const d = join(dir, 'rejected')
  return existsSync(d) ? readdirSync(d).filter((f) => f.endsWith('.tsv')) : []
}
