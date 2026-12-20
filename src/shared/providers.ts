import { lowerModelId } from './priceIdentity'

const MODELS_DEV_PROVIDER_IDS: Record<string, string> = {
  'deepseek-official': 'deepseek',
  'deepseek-account': 'deepseek',
  'kimi-coding': 'moonshotai',
  'minimax-cn': 'minimax',
  'zai-coding-cn': 'zhipuai',
  'claude': 'anthropic',
  'codex': 'openai',
  'fireworks': 'fireworks-ai',
  'together': 'togetherai',
  'vercel-ai-gateway': 'vercel',
  'kimi-code-plan-global': 'moonshotai',
  'kimi-code-plan-cn': 'moonshotai-cn',
  'zai-coding-plan': 'zai',
  'zhipuai-coding-plan': 'zhipuai',
  'xiaomi-token-plan-ams': 'xiaomi',
  'xiaomi-token-plan-cn': 'xiaomi',
  'xiaomi-token-plan-sgp': 'xiaomi',
  'minimax-coding-plan': 'minimax',
  'minimax-cn-coding-plan': 'minimax-cn',
}

export function modelsDevProviderOf(dshProviderId: string): string {
  return MODELS_DEV_PROVIDER_IDS[dshProviderId] ?? dshProviderId
}

export function isDeepSeekProvider(dshProviderId: string): boolean {
  return modelsDevProviderOf(dshProviderId) === 'deepseek'
}

export function deepSeekFamilyOf(model: string): 'flash' | 'pro' | undefined {
  const id = lowerModelId(model)
  if (!id.includes('deepseek-')) return undefined
  const flash = id.includes('-flash')
  const pro = id.includes('-pro')
  return flash === pro ? undefined : flash ? 'flash' : 'pro'
}

export function isDeepSeekFamilyModel(model: string): boolean {
  const id = lowerModelId(model)
  return id.includes('deepseek-') && (id.includes('-flash') || id.includes('-pro'))
}
