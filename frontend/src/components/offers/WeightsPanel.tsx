'use client'

// The priority weights panel: one 0–5 importance dial per factor. Weights are
// relative — the engine normalizes them to sum to 1 — so the panel shows the
// resulting normalized share next to each so the user sees how their priorities
// translate into the ranking. A "Reset" returns to the neutral equal-weight
// fallback. Nothing here encodes a candidate's priorities as a default; the
// view seeds it with uniform weights (modes/ofertas.md keeps the system
// fallback neutral on purpose).

import { RotateCcw } from 'lucide-react'
import { cn } from '@/lib/utils'
import { FACTORS, FACTOR_LABELS, normalizeWeights, type Factor, type FactorScores } from '@/lib/offerCompare'
import { Button, Panel } from '@/components/ui'

interface WeightsPanelProps {
  weights: FactorScores
  onChange: (factor: Factor, value: number) => void
  onReset: () => void
}

// Importance steps shown under each factor. 0 = "ignore this factor entirely".
const STEPS = [0, 1, 2, 3, 4, 5]

export function WeightsPanel({ weights, onChange, onReset }: WeightsPanelProps) {
  const normalized = normalizeWeights(weights)
  const isUniform = FACTORS.every((f) => weights[f] === weights.comp)

  return (
    <Panel
      title="Weights"
      meta="How much each factor counts"
      action={
        <Button
          tone="ghost"
          size="xs"
          icon={<RotateCcw size={12} aria-hidden />}
          onClick={onReset}
          disabled={isUniform}
          title="Weight every factor equally"
        >
          Reset
        </Button>
      }
    >
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-2">
        {FACTORS.map((f: Factor) => {
          const share = Math.round(normalized[f] * 100)
          return (
            <div key={f} className="flex items-center gap-3">
              <span className="text-label text-text-2 w-[132px] shrink-0 truncate" title={FACTOR_LABELS[f]}>{FACTOR_LABELS[f]}</span>
              <div
                className="flex gap-0.5 flex-1"
                role="radiogroup"
                aria-label={`${FACTOR_LABELS[f]} importance`}
                // One tab stop per factor; arrows move the choice (radio semantics).
                onKeyDown={(e) => {
                  const step =
                    e.key === 'ArrowRight' || e.key === 'ArrowUp' ? Math.min(5, weights[f] + 1)
                    : e.key === 'ArrowLeft' || e.key === 'ArrowDown' ? Math.max(0, weights[f] - 1)
                    : e.key === 'Home' ? 0
                    : e.key === 'End' ? 5
                    : null
                  if (step == null) return
                  e.preventDefault()
                  onChange(f, step)
                  const group = e.currentTarget
                  requestAnimationFrame(() => group.querySelector<HTMLElement>('[aria-checked="true"]')?.focus())
                }}
              >
                {STEPS.map((step) => {
                  const active = weights[f] >= step && step > 0
                  const isZeroSelected = weights[f] === 0 && step === 0
                  const checked = weights[f] === step
                  return (
                    <button
                      key={step}
                      type="button"
                      role="radio"
                      aria-checked={checked}
                      tabIndex={checked ? 0 : -1}
                      aria-label={step === 0 ? `${FACTOR_LABELS[f]}: ignore` : `${FACTOR_LABELS[f]} importance ${step} of 5`}
                      onClick={() => onChange(f, step)}
                      className={cn(
                        // 24px tall hit area around an 8px bar, so the row stays slim.
                        'group/step h-6 flex-1 flex items-center cursor-pointer rounded-sm',
                        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40',
                      )}
                      title={step === 0 ? 'Ignore this factor' : `Importance ${step} of 5`}
                    >
                      <span
                        aria-hidden
                        className={cn(
                          'block w-full h-2 rounded-sm transition-colors duration-150 ease-quart',
                          active
                            ? 'bg-accent group-hover/step:bg-accent-hover'
                            : isZeroSelected
                              ? 'bg-border-strong'
                              : 'bg-bg-panel group-hover/step:bg-border-default',
                        )}
                      />
                    </button>
                  )
                })}
              </div>
              <span
                className={cn('w-10 text-right text-label tabular-nums shrink-0', share === 0 ? 'text-text-4' : 'text-text-3')}
                title="This factor's share of the ranking"
              >
                {share}%
              </span>
            </div>
          )
        })}
      </div>
    </Panel>
  )
}
