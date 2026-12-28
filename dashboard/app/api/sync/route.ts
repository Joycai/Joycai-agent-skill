import { NextRequest } from 'next/server'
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
  const cloned = req.clone()
  let action = ''
  try {
    const data = JSON.parse(await cloned.text())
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
