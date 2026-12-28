import { NextRequest } from 'next/server'
import { verifyJsonOrigin } from '../../../server/http/guard'
import { GET as agentGet, POST as agentPost } from '../agent/route'
import { POST as batchPost } from '../batch/route'
import { GET as projectsGet, POST as projectsPost } from '../projects/route'
import { POST as providersPost } from '../providers/route'
import { GET as uploadsGet, POST as uploadsPost } from '../uploads/route'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const AGENT_ACTIONS = new Set([
  'localStatus',
  'localModels',
  'agent',
  'cancelRun',
  'executePlan',
  'approve',
])

// Backward-compatible dispatcher delegating to focused domain Route Handlers.
export async function POST(req: NextRequest) {
  const contentType = req.headers.get('content-type') || ''
  if (contentType.startsWith('multipart/form-data')) {
    return uploadsPost(req)
  }
  if (!verifyJsonOrigin(req)) return new Response(null, { status: 403 })
  const cloned = req.clone()
  let action = ''
  try {
    const raw = await cloned.text()
    if (raw.length > 8_000_000) return new Response(null, { status: 413 })
    const data = JSON.parse(raw)
    if (typeof data?.action === 'string') action = data.action
  } catch {
    return projectsPost(req)
  }
  if (action === 'discardUpload') return uploadsPost(req)
  if (action === 'batch') return batchPost(req)
  if (action === 'providers') return providersPost(req)
  if (AGENT_ACTIONS.has(action)) return agentPost(req)
  return projectsPost(req)
}

export async function GET(req: NextRequest) {
  const q = req.nextUrl.searchParams
  if (q.has('upload')) return uploadsGet(req)
  if (q.has('artwork')) return agentGet(req)
  return projectsGet(req)
}
