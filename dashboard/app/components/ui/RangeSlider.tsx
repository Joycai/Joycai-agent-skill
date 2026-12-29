'use client'

import type { CSSProperties } from 'react'

function nearestIndex(stops: readonly number[], value: number): number {
  let best = 0
  let dist = Infinity
  for (let i = 0; i < stops.length; i += 1) {
    const d = Math.abs(stops[i] - value)
    if (d < dist) {
      dist = d
      best = i
    }
  }
  return best
}

export function RangeSlider({
  label,
  stops,
  value,
  onChange,
  formatValue,
  disabled = false,
}: {
  label: string
  stops: readonly number[]
  value: number
  onChange: (value: number) => void
  formatValue: (value: number) => string
  disabled?: boolean
}) {
  const idx = nearestIndex(stops, value)
  const pct = stops.length > 1 ? (idx / (stops.length - 1)) * 100 : 0
  const trackStyle: CSSProperties & Record<'--pct', string> = {
    '--pct': `${pct}%`,
  }
  return (
    <div className="ui-slider">
      <div className="ui-slider-head">
        <span>{label}</span>
        <strong>{formatValue(value)}</strong>
      </div>
      <input
        type="range"
        className="ui-range"
        style={trackStyle}
        min={0}
        max={Math.max(0, stops.length - 1)}
        step={1}
        value={idx}
        disabled={disabled}
        aria-label={label}
        aria-valuetext={formatValue(value)}
        onChange={(e) => {
          const next = stops[Number(e.target.value)]
          if (next !== undefined) onChange(next)
        }}
      />
      <div className="ui-slider-stops">
        {stops.map((stop) => (
          <button
            type="button"
            key={stop}
            disabled={disabled}
            className={stop === value ? 'active' : undefined}
            onClick={() => onChange(stop)}
          >
            {formatValue(stop)}
          </button>
        ))}
      </div>
    </div>
  )
}
