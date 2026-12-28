import assert from 'node:assert/strict'
import test from 'node:test'
import { resizedTop, windowRange } from '../app/window-range.ts'

test('gallery window keeps full rows, the trailing partial row, and stable scroll height', () => {
  const count = 10000
  const height = 820
  for (const columns of [2, 3, 4, 5, 6]) {
    const layout = { columns, pitch: 241.3125, offset: 2 }
    const rows = Math.ceil(count / columns)
    const extent = rows * layout.pitch
    for (const top of [
      0,
      1,
      320,
      extent / 3,
      extent / 2,
      extent - height,
      extent,
    ]) {
      const { start, end, paddingTop, paddingBottom } = windowRange(
        count,
        layout,
        top,
        height,
      )
      assert.equal(start % columns, 0)
      assert(end === count || end % columns === 0)
      assert(start >= 0 && end > start && end <= count)
      assert(end - start <= 9 * columns)
      const rendered = Math.ceil((end - start) / columns)
      assert.equal(paddingTop + rendered * layout.pitch + paddingBottom, extent)
      assert(paddingTop <= top)
      assert(
        end === count || extent - paddingBottom >= top + height - layout.offset,
      )
      if (top >= extent - height) assert.equal(end, count)
    }
  }
})

test('list accounts for the heading, clamps old scroll offsets after filtering, and mounts two extra rows either side', () => {
  const list = { columns: 1, pitch: 60.5, offset: 43 }
  const middle = windowRange(10000, list, 43 + 5000 * 60.5, 605)
  assert.equal(middle.start, 4998)
  assert.equal(middle.end, 5012)
  const filtered = windowRange(100, list, 400000, 605)
  assert.equal(filtered.end, 100)
  assert.equal(filtered.paddingBottom, 0)
  assert.equal(windowRange(10000, list, 0, 605).start, 0)
  assert.deepEqual(windowRange(0, list, 0, 605), {
    start: 0,
    end: 0,
    paddingTop: 0,
    paddingBottom: 0,
  })
})

test('column and size changes preserve the leading visible sample and fractional scroll offset', () => {
  const wide = { columns: 5, pitch: 271.25, offset: 2 }
  const narrow = { columns: 3, pitch: 210.25, offset: 2 }
  assert.equal(resizedTop(0, wide, narrow), 0)
  const start = 451.25
  const top = resizedTop(wide.offset + wide.pitch * start, wide, narrow)
  const expected = Math.floor((451 * 5) / 3) + 0.25
  assert.equal(top, narrow.offset + expected * narrow.pitch)
  const next = windowRange(10000, narrow, top, 740)
  assert(next.start <= 451 * 5 && next.end > 451 * 5)
})
