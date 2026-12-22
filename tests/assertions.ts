import assert from 'node:assert/strict'

export function assertTextIncludesAll(value: string, parts: readonly string[], message?: string): void {
  assert.deepEqual(
    parts.filter(part => !value.includes(part)),
    [],
    message ?? `missing any of: ${parts.join(' | ')}`,
  )
}

export function assertArrayIncludesAll(values: readonly string[], parts: readonly string[], message?: string): void {
  assert.deepEqual(
    parts.filter(part => !values.includes(part)),
    [],
    message ?? `missing any of: ${parts.join(' | ')}`,
  )
}
