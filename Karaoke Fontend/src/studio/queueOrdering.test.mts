import assert from 'node:assert/strict'
import test from 'node:test'
import { dropQueueItem, moveQueueItem } from './queueOrdering.ts'

test('moveQueueItem moves entries by one position and preserves boundary order', () => {
  assert.deepEqual(moveQueueItem(['a', 'b', 'c'], 'b', -1), ['b', 'a', 'c'])
  assert.deepEqual(moveQueueItem(['a', 'b', 'c'], 'b', 1), ['a', 'c', 'b'])
  assert.deepEqual(moveQueueItem(['a', 'b'], 'a', -1), ['a', 'b'])
  assert.deepEqual(moveQueueItem(['a', 'b'], 'missing', 1), ['a', 'b'])
})

test('dropQueueItem moves the dragged entry to the target position', () => {
  assert.deepEqual(dropQueueItem(['a', 'b', 'c', 'd'], 'a', 'c'), ['b', 'c', 'a', 'd'])
  assert.deepEqual(dropQueueItem(['a', 'b', 'c', 'd'], 'd', 'b'), ['a', 'd', 'b', 'c'])
  assert.deepEqual(dropQueueItem(['a', 'b'], 'a', 'a'), ['a', 'b'])
  assert.deepEqual(dropQueueItem(['a', 'b'], 'missing', 'a'), ['a', 'b'])
})
