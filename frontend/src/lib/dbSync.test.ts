// dbSync.test.ts — the derived SQLite cache (electron/db): a repeated row
// number loads both rows, one broken source never blocks the others, and an
// older cache is rebuilt. Runs the real sync code on node:sqlite, because the
// app's better-sqlite3 binary is built for Electron. Fictional rows.
import { test, mock } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type Database from 'better-sqlite3'
import { initSchema, SCHEMA_VERSION, getMeta } from '../../electron/db/schema'
import { syncAll } from '../../electron/db/sync'

const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite')

function openDb(): Database.Database {
  const d = new DatabaseSync(':memory:')
  return {
    exec: (sql: string) => d.exec(sql),
    prepare: (sql: string) => d.prepare(sql),
    transaction: (fn: (...a: unknown[]) => unknown) => (...a: unknown[]) => {
      d.exec('BEGIN')
      try { const r = fn(...a); d.exec('COMMIT'); return r } catch (e) { d.exec('ROLLBACK'); throw e }
    },
  } as unknown as Database.Database
}

function dataFolder(): string {
  const root = mkdtempSync(join(tmpdir(), 'starpath-db-'))
  mkdirSync(join(root, 'data'))
  mkdirSync(join(root, 'reports/tier-1'), { recursive: true })
  writeFileSync(join(root, 'data/scouting.md'), [
    '| # | Date | Company | Role | Match | Ease | Tier | Eligibility | Report | Deadline | Promotion Hint | Notes |',
    '|---|---|---|---|---|---|---|---|---|---|---|---|',
    '| 4 | 2031-06-01 | Nimbus Robotics | Buyer | 8 | 7 | T1 | green | — | n/d | READY | |',
    '| 4 | 2031-06-02 | Contoso | Planner | 7 | 7 | T2 | green | — | n/d | MONITOR | |', ''].join('\n'))
  writeFileSync(join(root, 'data/applications.md'), [
    '| # | Date | Company | Role | Score | Status | PDF | Deadline | Report | Notes |',
    '|---|---|---|---|---|---|---|---|---|---|',
    '| 2 | 2031-06-01 | Nimbus Robotics | Buyer | M8 E7 | Applied | ❌ | n/d | — | |',
    '| 2 | 2031-06-02 | Contoso | Planner | M7 E7 | Applied | ❌ | n/d | — | |', ''].join('\n'))
  writeFileSync(join(root, 'data/pipeline.md'), '## Pending\n- [ ] https://jobs.example.com/a/1 | Fabrikam | Clerk\n')
  writeFileSync(join(root, 'reports/tier-1/Nimbus Robotics - Buyer.md'), '# Scouting: Nimbus Robotics — Buyer\n')
  return root
}

const companies = (db: Database.Database, table: string) =>
  (db.prepare(`SELECT company FROM ${table} ORDER BY num, rowid`).all() as { company: string }[]).map(r => r.company)

test('a number used twice in a tracker keeps both rows and every other source loads', () => {
  const root = dataFolder()
  try {
    const db = openDb()
    initSchema(db)
    const out = syncAll(db, root)
    assert.deepEqual(companies(db, 'scouting'), ['Nimbus Robotics', 'Contoso'])
    assert.deepEqual(companies(db, 'applications'), ['Nimbus Robotics', 'Contoso'])
    assert.equal(out.pipeline.rows, 1)
    assert.equal(out.reports.rows, 1)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('a source that fails to load is logged once and does not stop the others', () => {
  const root = dataFolder()
  const logged = mock.method(console, 'error', () => {})
  try {
    const db = openDb()
    initSchema(db)
    db.exec('DROP TABLE scouting')
    const out = syncAll(db, root)
    assert.match(out.scouting.error ?? '', /scouting/)
    assert.equal(out.applications.rows, 2)
    assert.equal(out.pipeline.rows, 1)
    assert.equal(out.reports.rows, 1)
    syncAll(db, root)
    assert.equal(logged.mock.callCount(), 1)
  } finally { logged.mock.restore(); rmSync(root, { recursive: true, force: true }) }
})

test('a cache from the previous schema is dropped and rebuilt', () => {
  const root = dataFolder()
  try {
    const db = openDb()
    db.exec('CREATE TABLE _meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)')
    db.exec(`INSERT INTO _meta VALUES ('schema_version', '${SCHEMA_VERSION - 1}'), ('scouting_mtime', '1')`)
    db.exec('CREATE TABLE scouting (num INTEGER PRIMARY KEY)')
    initSchema(db)
    assert.equal(getMeta(db, 'schema_version'), String(SCHEMA_VERSION))
    syncAll(db, root)
    assert.equal(companies(db, 'scouting').length, 2)
  } finally { rmSync(root, { recursive: true, force: true }) }
})
