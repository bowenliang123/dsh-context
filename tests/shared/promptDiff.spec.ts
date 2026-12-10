import assert from 'node:assert/strict'
import { test } from 'vitest'
import { charParts, textDiff } from '../../src/shared/promptDiff'

test('diffs changed lines in both directions', () => {
  assert.deepEqual(textDiff('same\nold\nend', 'same\nnew\nend'), [
    { type: 'same', text: 'same' },
    { type: 'del', text: 'old' },
    { type: 'ins', text: 'new' },
    { type: 'same', text: 'end' },
  ])
})

test('keeps insertions and deletions around common lines', () => {
  assert.deepEqual(textDiff('a\nb', 'a\nnew\nb'), [
    { type: 'same', text: 'a' },
    { type: 'ins', text: 'new' },
    { type: 'same', text: 'b' },
  ])
  assert.deepEqual(textDiff('a\nold\nb', 'a\nb'), [
    { type: 'same', text: 'a' },
    { type: 'del', text: 'old' },
    { type: 'same', text: 'b' },
  ])
})

test('handles trailing additions and deletions', () => {
  assert.deepEqual(textDiff('a\nb', 'a'), [{ type: 'same', text: 'a' }, { type: 'del', text: 'b' }])
  assert.deepEqual(textDiff('a', 'a\nb'), [{ type: 'same', text: 'a' }, { type: 'ins', text: 'b' }])
})

test('handles empty and disjoint texts', () => {
  assert.deepEqual(textDiff('', 'new'), [{ type: 'ins', text: 'new' }])
  assert.deepEqual(textDiff('old', ''), [{ type: 'del', text: 'old' }])
  assert.deepEqual(textDiff('a\nc', 'b\nd'), [
    { type: 'del', text: 'a' },
    { type: 'del', text: 'c' },
    { type: 'ins', text: 'b' },
    { type: 'ins', text: 'd' },
  ])
})

test('splits character changes into common prefix, middle and suffix', () => {
  assert.deepEqual(charParts('old model', 'new model'), {
    prefix: '',
    beforeMid: 'old',
    afterMid: 'new',
    suffix: ' model',
  })
  assert.deepEqual(charParts('same', 'same'), { prefix: 'same', beforeMid: '', afterMid: '', suffix: '' })
  assert.deepEqual(charParts('abc', 'xyz'), { prefix: '', beforeMid: 'abc', afterMid: 'xyz', suffix: '' })
  assert.deepEqual(charParts('read', 'read tool'), { prefix: 'read', beforeMid: '', afterMid: ' tool', suffix: '' })
  assert.deepEqual(charParts('😀', '😁'), { prefix: '', beforeMid: '😀', afterMid: '😁', suffix: '' })
  assert.deepEqual(charParts('😀x', '😁x'), { prefix: '', beforeMid: '😀', afterMid: '😁', suffix: 'x' })
  const crossBoundaryBefore = String.fromCodePoint(0x1f600)
  const crossBoundaryAfter = String.fromCodePoint(0x1f200)
  assert.deepEqual(charParts(crossBoundaryBefore, crossBoundaryAfter), {
    prefix: '',
    beforeMid: crossBoundaryBefore,
    afterMid: crossBoundaryAfter,
    suffix: '',
  })
})
