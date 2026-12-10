import { diffTrimmedLines } from 'diff'

export type DiffOp = { type: 'same' | 'del' | 'ins'; text: string }

export function textDiff(before: string, after: string): DiffOp[] {
  const parts = diffTrimmedLines(before, after, { timeout: 20, maxEditLength: 2000 })
  /* v8 ignore next 6 */
  if (parts === undefined) {
    return [
      ...before.split('\n').map(text => ({ type: 'del' as const, text })),
      ...after.split('\n').map(text => ({ type: 'ins' as const, text })),
    ]
  }
  return parts.flatMap((part) => {
    const type = part.added ? 'ins' : part.removed ? 'del' : 'same'
    const lines = part.value.split('\n')
    if (lines.at(-1) === '') lines.pop()
    return lines.map(text => ({ type, text }))
  })
}

export function charParts(before: string, after: string): {
  prefix: string
  beforeMid: string
  afterMid: string
  suffix: string
} {
  let prefix = 0
  while (prefix < before.length && prefix < after.length && before[prefix] === after[prefix]) prefix++
  if (prefix > 0
    && /[\uD800-\uDBFF]/.test(before[prefix - 1])
    && /[\uD800-\uDBFF]/.test(after[prefix - 1])) prefix--
  let suffix = 0
  while (suffix < before.length - prefix && suffix < after.length - prefix
    && before[before.length - 1 - suffix] === after[after.length - 1 - suffix]) suffix++
  if (suffix > 0
    && /[\uDC00-\uDFFF]/.test(before[before.length - suffix])
    && /[\uDC00-\uDFFF]/.test(after[after.length - suffix])) suffix--
  return {
    prefix: before.slice(0, prefix),
    beforeMid: before.slice(prefix, before.length - suffix),
    afterMid: after.slice(prefix, after.length - suffix),
    suffix: before.slice(before.length - suffix),
  }
}
