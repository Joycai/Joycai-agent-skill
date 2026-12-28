export function ProgressBar({
  value,
  max,
  ariaLabel,
}: {
  value: number
  max: number
  ariaLabel: string
}) {
  const safeMax = max > 0 ? max : 1
  const clamped = Math.max(0, Math.min(value, safeMax))
  const pct = (clamped / safeMax) * 100
  return (
    <div
      className="ui-progress"
      role="progressbar"
      aria-label={ariaLabel}
      aria-valuemin={0}
      aria-valuemax={safeMax}
      aria-valuenow={clamped}
    >
      <div className="ui-progress-fill" style={{ width: `${pct}%` }} />
    </div>
  )
}
