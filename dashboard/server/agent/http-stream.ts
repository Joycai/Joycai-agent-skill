import type { AgentEvent, RunInput } from '../../shared/agent.ts'
import { failureResponse, noStore } from '../http/guard.ts'
import { connect } from '../storage/db.ts'
import { runAgent, safeFailure } from './orchestrator.ts'

export function streamAgentResponse(input: RunInput, client: AbortSignal) {
  let db: ReturnType<typeof connect>
  try {
    db = connect()
  } catch (e) {
    return failureResponse(e)
  }
  const encoder = new TextEncoder()
  const closed = new AbortController()
  const signal = AbortSignal.any([client, closed.signal])
  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      function send(event: AgentEvent) {
        if (signal.aborted) return
        try {
          controller.enqueue(
            encoder.encode('data: ' + JSON.stringify(event) + '\n\n'),
          )
        } catch {
          closed.abort()
        }
      }
      try {
        await runAgent(db, input, signal, send)
      } catch (e) {
        send({ type: 'error', message: safeFailure(e) })
      } finally {
        db.close()
        if (!closed.signal.aborted) {
          try {
            controller.close()
          } catch {
            // client disconnected concurrently
          }
        }
      }
    },
    cancel() {
      closed.abort()
    },
  })
  return new Response(body, {
    headers: {
      ...noStore,
      'Content-Type': 'text/event-stream; charset=utf-8',
      'X-Accel-Buffering': 'no',
    },
  })
}
