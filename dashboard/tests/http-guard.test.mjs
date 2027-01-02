import assert from 'node:assert/strict'
import test from 'node:test'
import { NextRequest } from 'next/server.js'
import { SyncError } from '../server/core/errors.ts'
import {
  failureResponse,
  readJsonBody,
  verifyJsonOrigin,
} from '../server/http/guard.ts'

function makeReq(headers, body = '{}') {
  return new NextRequest('http://127.0.0.1:3210/api/projects', {
    method: 'POST',
    headers: {
      host: '127.0.0.1:3210',
      origin: 'http://127.0.0.1:3210',
      'x-framebase': '1',
      ...headers,
    },
    body,
  })
}

test('verifyJsonOrigin accepts application/json with charset=utf-8 and rejects cross-origin', () => {
  assert.equal(
    verifyJsonOrigin(makeReq({ 'content-type': 'application/json' })),
    true,
  )
  assert.equal(
    verifyJsonOrigin(
      makeReq({ 'content-type': 'application/json; charset=utf-8' }),
    ),
    true,
  )
  assert.equal(
    verifyJsonOrigin(
      makeReq({
        'content-type': 'application/json',
        origin: 'http://evil.example',
      }),
    ),
    false,
  )
  assert.equal(
    verifyJsonOrigin(makeReq({ 'content-type': 'text/plain' })),
    false,
  )
})

test('readJsonBody enforces UTF-8 byte ceiling and rejects non-object JSON payloads', async () => {
  const ok = await readJsonBody(
    makeReq({ 'content-type': 'application/json' }, JSON.stringify({ ok: true })),
  )
  assert.equal(ok.ok, true)

  const arr = await readJsonBody(
    makeReq({ 'content-type': 'application/json' }, '[1,2,3]'),
  )
  assert.equal(arr.ok, false)
  assert.equal(arr.response.status, 400)

  const primitive = await readJsonBody(
    makeReq({ 'content-type': 'application/json' }, '"hello"'),
  )
  assert.equal(primitive.ok, false)
  assert.equal(primitive.response.status, 400)

  // 4 Chinese characters = 12 UTF-8 bytes (> 8 byte limit, <= 8 UTF-16 chars)
  const multibyte = await readJsonBody(
    makeReq({ 'content-type': 'application/json' }, '{"a":"中文测试"}'),
    10,
  )
  assert.equal(multibyte.ok, false)
  assert.equal(multibyte.response.status, 413)
})

test('failureResponse exposes SyncError code and hides raw internal errors as 503', async () => {
  const res = failureResponse(
    new SyncError('缺少项目登记表。', 422, { hint: true }, 'MISSING_MANIFEST'),
  )
  assert.equal(res.status, 422)
  const body = await res.json()
  assert.equal(body.code, 'MISSING_MANIFEST')
  assert.equal(body.hint, true)

  const prevError = console.error
  console.error = () => {}
  try {
    const internal = failureResponse(new Error('secret db crash'))
    assert.equal(internal.status, 503)
    const internalBody = await internal.json()
    assert.equal(internalBody.message.includes('secret'), false)
  } finally {
    console.error = prevError
  }
})
