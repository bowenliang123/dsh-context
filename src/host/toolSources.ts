import {meetsBaseline} from '../shared/version'

export const MCP_PREFIX = 'mcp__'

const RUN_CODE_PACKAGE = '@deepseek-ai/dsh-tool-registry-ptc'
const RUN_CODE_EXECUTOR_PACKAGE = '@deepseek-ai/dsh-tool-executor-ptc'
const LEGACY_RUN_CODE_PACKAGE = '@deepseek-ai/dsh-tools'

export function mcpServerOf(name: string): string | undefined {
  if (!name.startsWith(MCP_PREFIX)) return undefined
  const cut = name.lastIndexOf('__')
  if (cut < MCP_PREFIX.length) return undefined
  const server = name.slice(MCP_PREFIX.length, cut)
  return server.length > 0 ? server : undefined
}

export function mcpSourceOf(name: string): string | undefined {
  const server = mcpServerOf(name)
  return server !== undefined ? `mcp:${server}` : undefined
}

export function runCodeSourceOf(name: string, version?: string): string | undefined {
  if (name !== 'run_code') return undefined
  if (version === undefined || meetsBaseline(version, '0.2.3-alpha.3')) return RUN_CODE_PACKAGE
  if (meetsBaseline(version, '0.2.2-alpha.2')) return RUN_CODE_EXECUTOR_PACKAGE
  return LEGACY_RUN_CODE_PACKAGE
}
