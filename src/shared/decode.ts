export function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' ? (value as Record<string, unknown>) : null
}

export function asPlainObject(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null
}

export function amountOf(value: unknown): number | null {
  const n = typeof value === 'string' ? Number(value) : value
  return typeof n === 'number' && Number.isFinite(n) && n >= 0 ? n : null
}

export function addSafeCount(a: number, b: number): number {
  const left = Number.isFinite(a) ? a : 0
  const right = Number.isFinite(b) ? b : 0
  const sum = left + right
  if (!Number.isFinite(sum)) return sum > 0 ? Number.MAX_SAFE_INTEGER : 0
  return Math.min(Number.MAX_SAFE_INTEGER, Math.max(0, Math.round(sum)))
}

export function ownGet<T extends object>(rec: T | undefined, key: unknown): T[keyof T] | undefined {
  return rec !== undefined && typeof key === 'string' && Object.hasOwn(rec, key) ? (rec as Record<string, T[keyof T]>)[key] : undefined
}

export function stringOf(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined
}
