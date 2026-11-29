export const TPS_PLAUSIBLE_MAX = 1_000

export function plausibleTpsOf(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null
  if (value <= 0 || value > TPS_PLAUSIBLE_MAX) return null
  return value
}
