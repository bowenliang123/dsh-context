export function nonEmptyStringOf(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined
}

export function canonicalPtcEventType(type: string): string {
  if (type === 'plugin:tool/code-dispatch-start' || type === 'tool/ptc-dispatch-start') return 'tool/ptc-dispatch-start'
  if (type === 'plugin:tool/code-dispatch' || type === 'tool/ptc-dispatch') return 'tool/ptc-dispatch'
  return type
}

function ptcKeyOf(value: unknown): string | undefined {
  const key = nonEmptyStringOf(value)
  return key === undefined || key === '__proto__' ? undefined : key
}

export function ptcRootCallIdOf(data: {rootCallId?: unknown; parentCallId?: unknown} | null | undefined): string | undefined {
  return ptcKeyOf(data?.rootCallId) ?? ptcKeyOf(data?.parentCallId)
}

export function ptcSubCallIdOf(data: {subCallId?: unknown} | null | undefined): string | undefined {
  return ptcKeyOf(data?.subCallId)
}

export function countableToolName(name: string): boolean {
  return name !== '' && name !== '__proto__'
}
