// A button label that keeps its width while it changes ("Save profile" →
// "Saving…" → "Saved"): the widest wording sits invisibly in the same grid
// cell, so the button never shrinks under the pointer (DESIGN-meta § 7a).
export function StableLabel({ label, reserve }: { label: string; reserve: string }) {
  return (
    <span className="inline-grid">
      <span className="col-start-1 row-start-1 text-center">{label}</span>
      <span aria-hidden className="invisible col-start-1 row-start-1">{reserve}</span>
    </span>
  )
}
