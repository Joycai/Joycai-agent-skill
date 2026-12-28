// Geometry is measured in CSS pixels. Keep the fractional part of the row
// height: rounding even half a pixel causes visible drift in a long project.
export type Layout = { columns: number; pitch: number; offset: number }

export function windowRange(
  count: number,
  { columns, pitch, offset }: Layout,
  scrollTop: number,
  height: number,
) {
  const rows = Math.ceil(count / columns)
  const top = Math.max(0, scrollTop - offset)
  const first = Math.min(Math.floor(top / pitch), Math.max(0, rows - 1))
  const last = Math.ceil((top + height) / pitch)
  // Keep whole rows on either side for wheel scrolling and keyboard focus.
  const from = Math.max(0, first - 2)
  const to = Math.min(rows, Math.max(first + 1, last) + 2)
  return {
    start: from * columns,
    end: Math.min(count, to * columns),
    paddingTop: from * pitch,
    paddingBottom: (rows - to) * pitch,
  }
}

// Keep the leading visible sample in view when the assistant or a container
// query changes the available width, including changes in the column count.
export function resizedTop(scrollTop: number, before: Layout, after: Layout) {
  if (scrollTop <= before.offset) return scrollTop
  const pos = (scrollTop - before.offset) / before.pitch
  const row = Math.floor(pos)
  const nextRow = Math.floor((row * before.columns) / after.columns)
  return after.offset + (nextRow + (pos - row)) * after.pitch
}
