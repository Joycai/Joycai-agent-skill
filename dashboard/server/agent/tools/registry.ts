import type {
  Deletion,
  ImagePlan,
  ImportProposal,
  ReplaceProposal,
} from '../../../shared/agent.ts'
import type { Change, Patch, Sample } from '../../../shared/library.ts'
import { SyncError } from '../../core/errors.ts'
import { createCatalogTools } from './catalog-tools.ts'
import { createInspectTool } from './inspect-tools.ts'
import { createProposalTools } from './proposal-tools.ts'
import { createRefTable, requireValid } from './ref-table.ts'
import type {
  ImageInspectContentBlock,
  ImageInspectRequest,
  ToolArgs,
  ToolDefinition,
  ToolKind,
  ToolSessionContext,
  ToolSource,
} from './types.ts'

export type {
  ImageInspectContentBlock,
  ImageInspector,
  ImageInspectRequest,
  ImageInspectResult,
  ToolArgs,
  ToolDefinition,
  ToolExecutionOutput,
  ToolKind,
  ToolSessionContext,
  ToolSource,
} from './types.ts'

// Backwards-compatible alias for existing callers/tests
export type ToolContext = ToolSessionContext

function parseAndValidateArgs(tool: ToolDefinition, raw: string): ToolArgs {
  let args: unknown
  try {
    args = JSON.parse(raw)
  } catch {
    throw new SyncError('工具参数不完整，未生成提案。')
  }
  requireValid(args && typeof args === 'object' && !Array.isArray(args))
  const obj = args as ToolArgs
  const required = tool.required ?? Object.keys(tool.properties)
  requireValid(
    required.every((k) => Object.hasOwn(obj, k)) &&
      Object.keys(obj).every((k) => Object.hasOwn(tool.properties, k)),
  )
  return obj
}

function toOpenAiDef(t: ToolDefinition) {
  return {
    type: 'function' as const,
    function: {
      name: t.name,
      description: t.description,
      parameters: {
        type: 'object',
        properties: t.properties,
        required: t.required ?? Object.keys(t.properties),
        additionalProperties: false,
      },
    },
  }
}

function toMcpDef(t: ToolDefinition) {
  return {
    name: t.name,
    description: t.description,
    inputSchema: {
      type: 'object',
      properties: t.properties,
      required: t.required ?? Object.keys(t.properties),
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      openWorldHint: false,
    },
  }
}

export function createToolRegistry(
  scope: Sample[],
  notes: boolean,
  context?: ToolSessionContext,
) {
  const ctx: ToolSessionContext = context ?? {}
  const changes = new Map<number, Patch>()
  const deletions = new Map<number, string>()
  const imports: ImportProposal[] = []
  const replacements: ReplaceProposal[] = []
  const extensions = new Map<string, unknown>()
  let imagePlan: ImagePlan | undefined
  let pendingInspect: ImageInspectRequest | undefined
  let matches: string[] | undefined

  const activeSamples = ctx.active ?? scope
  const refs = createRefTable(scope, activeSamples)

  const registry = new Map<string, ToolDefinition>()

  function register(tool: ToolDefinition) {
    if (tool.enabled && !tool.enabled(ctx)) return
    registry.set(tool.name, tool)
  }

  const catalog = createCatalogTools(
    refs,
    notes,
    ctx,
    (ids) => {
      matches = ids
    },
    () => matches !== undefined,
  )
  for (const tool of catalog.tools) register(tool)

  const proposalTools = createProposalTools(refs, ctx, {
    changes,
    deletions,
    imports,
    replacements,
    setImagePlan: (plan) => {
      imagePlan = plan
    },
  })
  for (const tool of proposalTools) register(tool)

  register(
    createInspectTool(refs, (req) => {
      pendingInspect = req
    }),
  )

  async function applySources(sources: readonly ToolSource[]) {
    for (const source of sources) {
      const externalTools = await source.listTools(ctx)
      for (const tool of externalTools) register(tool)
    }
  }

  function list(filter?: { kinds?: ToolKind[] }) {
    const all = [...registry.values()]
    if (!filter?.kinds?.length) return all
    const allowed = new Set(filter.kinds)
    return all.filter((t) => allowed.has(t.kind))
  }

  function execute(name: string, raw: string): string {
    const tool = registry.get(name)
    requireValid(tool)
    const obj = parseAndValidateArgs(tool, raw)
    const result = tool.execute(obj, ctx)
    if (result instanceof Promise) {
      throw new SyncError(`工具 ${name} 为异步工具，请使用 executeAsync 调用。`)
    }
    return JSON.stringify(result)
  }

  async function executeAsync(
    name: string,
    raw: string,
  ): Promise<{ text: string; content?: ImageInspectContentBlock[] }> {
    const tool = registry.get(name)
    requireValid(tool)
    const obj = parseAndValidateArgs(tool, raw)
    const result = await tool.execute(obj, ctx)
    if (
      result &&
      typeof result === 'object' &&
      'content' in result &&
      Array.isArray((result as { content: unknown }).content)
    ) {
      const content = (result as { content: ImageInspectContentBlock[] }).content
      const text =
        'text' in result && typeof result.text === 'string'
          ? result.text
          : content
              .filter((c): c is { type: 'text'; text: string } => c.type === 'text')
              .map((c) => c.text)
              .join('\n')
      return { text, content }
    }
    return { text: JSON.stringify(result) }
  }

  return {
    summary: catalog.summary,
    get definitions() {
      return [...registry.values()].map(toOpenAiDef)
    },
    register,
    applySources,
    list,
    has: (name: string) => registry.has(name),
    kindOf: (name: string): ToolKind | undefined => registry.get(name)?.kind,
    isReadOnly: (name: string): boolean => registry.get(name)?.kind === 'read',
    toOpenAiTools: (filter?: { kinds?: ToolKind[] }) =>
      list(filter).map(toOpenAiDef),
    toMcpTools: (filter?: { kinds?: ToolKind[] }) => list(filter).map(toMcpDef),
    execute,
    executeAsync,
    matches: () => matches,
    changes: (): Change[] =>
      Array.from(changes, ([key, patch]) => ({
        path: refs.sample(key).path,
        patch,
      })),
    deletions: (): Deletion[] =>
      Array.from(deletions, ([key, reason]) => ({
        path: refs.sample(key).path,
        reason,
      })),
    imagePlan: () => imagePlan,
    imports: () => imports,
    replacements: () => replacements,
    setExtension: (key: string, value: unknown) => {
      extensions.set(key, value)
    },
    extensions: (): Record<string, unknown> | undefined =>
      extensions.size ? Object.fromEntries(extensions) : undefined,
    consumeInspect: () => {
      const next = pendingInspect
      pendingInspect = undefined
      return next
    },
  }
}

export const toolRegistry = createToolRegistry
export type ToolRegistry = ReturnType<typeof createToolRegistry>
