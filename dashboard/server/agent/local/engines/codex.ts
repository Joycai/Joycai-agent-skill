import { join } from 'node:path'
import { codexModelPresets, engineEfforts } from '../../../../shared/agent.ts'
import { SyncError } from '../../../core/errors.ts'
import { readOutput, runProcess } from './process.ts'
import type { LocalEngineAdapter, LocalEngineInvokeContext } from './types.ts'

export const codexAdapter: LocalEngineAdapter = {
  id: 'codex',
  label: 'Codex',
  efforts: engineEfforts.codex,
  supportsImageGeneration: true,
  formatMediaPromptInstructions: () =>
    ' Do not use other agents. Use built-in image_generation or any available MCP image tool, and save or copy the finished image to exactly ./result.png in the current directory.',
  async listModels() {
    return [...codexModelPresets]
  },
  async invoke(ctx: LocalEngineInvokeContext) {
    const { cli, dir, identity, media, prompt, files, model, effort, mcp, signal } = ctx
    const args = [
      'exec',
      '--ephemeral',
      '--skip-git-repo-check',
      ...(!media ? ['--ignore-user-config'] : []),
      '--no-subagents',
      '--web-search',
      'disabled',
      '--sandbox',
      media ? 'workspace-write' : 'read-only',
      media ? '--enable' : '--disable',
      'image_generation',
      ...(mcp
        ? [
            '-c',
            'mcp_servers.framebase.url=' + JSON.stringify(mcp.url),
            '-c',
            'mcp_servers.framebase.bearer_token_env_var="FRAMEBASE_MCP_TOKEN"',
          ]
        : []),
      ...(model ? ['--model', model] : []),
      ...(effort ? ['--effort', effort] : []),
      ...files.flatMap((name) => ['--image', join(dir, name)]),
      '-',
    ]
    const extraEnv = mcp ? { FRAMEBASE_MCP_TOKEN: mcp.token } : undefined
    const text = await runProcess(cli.file, args, dir, prompt, signal, extraEnv)
    signal.throwIfAborted()
    if (!media) return { text }
    const output = await readOutput(dir, identity).catch((error) => {
      if (error instanceof SyncError) throw error
      throw new SyncError(
        '未收到有效的 result.png。请检查本机代理是否支持生图或改图，并允许将结果保存到临时工作区。',
      )
    })
    return { text, output }
  },
}
