# Batch Processing

Process multiple job listings in parallel via `claude -p` workers. Each worker runs a **scouting evaluation** (the same Dimensional Scoring Framework as interactive mode — see `batch-prompt.md`): eligibility gate, Match / Ease and verdict via `scripts/score-listing.mjs`, a tiered report, a scouting TSV, and a `data/score-history.tsv` row. Evaluation never generates PDFs — CV tailoring is the separate `pdf` skill.

**Report depth is banded** (token-cost lever 5 in `TODO.md`): every listing is logged fully and every tier writes the complete score-history row + scouting TSV, but the prose report shrinks with the tier — T1 (`go`) gets the full sections, T2 (`stretch` / `solid` / `thin`) a short summary, T3 (`growth`) a compact Gap & Growth roadmap, and T4 (`skip`, and Blocked listings that fail the eligibility gate) no report file at all. All written reports keep the universal header and the `## Dimensional scoring` table, so downstream parsers see the same shape everywhere. The mapping is pinned by `scripts/batch-prompt-parity.test.mjs` against `modes/scouting.md`.

Workers read `batch/cv-summary.md` — a compact, deterministically-generated summary of the user's CV — instead of the full `user/cv.md`. The runner refreshes it before spawning (`node scripts/cv-summary.mjs --if-stale`); it's gitignored derived data, safe to delete, and `batch-prompt.md` documents the fallback to `user/cv.md` when it's missing. The same prompt bundle also powers the desktop app's per-listing eval spawns (see `frontend/src/lib/evalSpawn.ts`), which pass it verbatim via `--append-system-prompt-file` — hence the "Unresolved placeholders" note in `batch-prompt.md`.

## Quick Start

1. **Add offers** to `batch-input.tsv` (tab-separated: `id`, `url`, `source`, `notes`):

   ```tsv
   id	url	source	notes
   1	https://jobs.example.com/role-a	LinkedIn	
   2	https://greenhouse.io/company/role-b	Greenhouse	priority
   ```

   Tip: `node scripts/triage-pipeline.mjs --emit-batch` generates this file from the top-ranked pending URLs in `data/pipeline.md` (zero-token triage).

2. **Dry run** to preview what will be processed:

   ```bash
   ./batch/batch-runner.sh --dry-run
   ```

3. **Run the batch**:

   ```bash
   ./batch/batch-runner.sh
   ```

4. **Results** are merged into `data/scouting.md` (via `scripts/merge-scouting.mjs`) and verified with `scripts/verify-pipeline.mjs` at the end of the run.

## Options

| Flag | Default | Description |
|------|---------|-------------|
| `--parallel N` | `1` | Number of concurrent `claude -p` workers |
| `--dry-run` | off | Preview pending offers without processing |
| `--retry-failed` | off | Only retry offers marked as `failed` in state |
| `--start-from N` | `0` | Skip offers with ID below N |
| `--max-retries N` | `2` | Max retry attempts per offer before giving up |
| `--min-score N` | `0` (off) | Mark offers whose Priority (`√(Match × Ease)`) is below N as `skipped` in state |

## Directory Layout

```
batch/
  batch-runner.sh          # Orchestrator script
  batch-prompt.md          # Compact worker prompt (parity-tested against modes/_shared.md)
  batch-input.tsv          # Input offers (you create this, or triage-pipeline.mjs does)
  batch-state.tsv          # Processing state (auto-managed, resumable)
  logs/                    # Per-offer worker logs ({report_num}-{id}.log)
  logs/usage.tsv           # Per-spawn token/cost accounting (auto-appended)
  scouting-additions/      # Scouting TSV lines produced by workers
  tracker-additions/       # Application-flow TSVs (legacy/manual; usually empty)
```

## How It Works

1. **batch-runner.sh** reads `batch-input.tsv` and `batch-state.tsv` to determine which offers need processing.
2. For each pending offer, it assigns a report number and launches a `claude -p --output-format json` worker with `batch-prompt.md` appended to the system prompt **verbatim** — per-listing values (URL, JD file, report number, date, id) travel in the user message, so the system prompt stays byte-identical across workers and the API prompt cache serves every spawn after the first (token-cost lever 4). When the installed CLI supports it, the runner also passes `--exclude-dynamic-system-prompt-sections` so git-status churn from workers writing files doesn't break the cached prefix mid-batch.
3. Each worker scores the listing (judgment dims → `scripts/score-listing.mjs` for the math), writes a report to `reports/tier-{N}/{Company} - {Role}.md`, appends a `data/score-history.tsv` row, and drops a scouting TSV in `scouting-additions/`.
4. The runner parses each worker's final result event (`scripts/parse-batch-result.mjs`) for the score, the worker's own `status` and the token usage, appending one accounting row per spawn to `logs/usage.tsv`. Only a worker that reports `completed` is recorded as completed; one that ends without a status is `failed` and can be retried.
5. After all workers finish, the runner calls `scripts/merge-scouting.mjs` (and `merge-tracker.mjs` for any application-flow TSVs), `scripts/tick-pipeline.mjs --batch` (ticks the finished listings that have a score row in `data/pipeline.md`, which workers may not write), then `scripts/verify-pipeline.mjs`.

## Token accounting

`logs/usage.tsv` records per-spawn `input_tokens`, `cache_creation_tokens`, `cache_read_tokens`, `output_tokens`, `cost_usd`, `duration_ms`, and `num_turns` — the measurement baseline for the token-cost reduction project in `TODO.md`. Column order is defined in `scripts/lib/batch-usage.mjs`.

## Prompt drift protection

`batch-prompt.md` is a compact copy of the evaluation pipeline. Structural agreement with `modes/_shared.md` (score-history header, dimension names, calibration constants, banned legacy content) is pinned by `scripts/batch-prompt-parity.test.mjs` — `npm test` fails if either file changes incompatibly. The runner additionally refuses to start on a `scoring-version` stamp mismatch.

## Resumability

`batch-state.tsv` tracks the status of every offer (`pending`, `processing`, `completed`, `skipped`, `failed`). If the batch is interrupted, re-running `batch-runner.sh` picks up where it left off — completed offers are skipped automatically. An offer that failed `--max-retries` times is skipped until you raise that number.

When Claude is signed out, the runner stops at once, spends no retry, leaves the remaining offers `pending` and exits 3. Run `claude auth login`, then start it again.

A PID-based lock file (`batch-runner.pid`) prevents concurrent batch runs. If a previous run crashed, the stale lock is detected and removed automatically.

## Prerequisites

- `claude` CLI in PATH (Claude Max subscription for default model)
- Node.js >= 18
- `batch-input.tsv` with at least one offer
