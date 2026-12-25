import assert from 'node:assert/strict'
import test from 'node:test'
import { playbackQueueService } from './playbackQueueService.ts'

test('playback queue client calls the persisted queue routes and serializes mutations', async () => {
  const calls: { path: string; method: string; body?: string }[] = []
  const originalFetch = globalThis.fetch
  globalThis.fetch = async (input, init) => {
    const url = new URL(String(input), 'http://studio.local')
    const method = init?.method ?? 'GET'
    calls.push({ path: url.pathname, method, body: typeof init?.body === 'string' ? init.body : undefined })
    return method === 'DELETE' && url.pathname === '/api/queue'
      ? new Response(null, { status: 204 })
      : Response.json({ data: [] })
  }

  try {
    await playbackQueueService.list()
    await playbackQueueService.add('song-id')
    await playbackQueueService.playNext('next-song')
    await playbackQueueService.reorder(['item-2', 'item-1'])
    await playbackQueueService.remove('item/with space')
    await playbackQueueService.clear()
  } finally {
    globalThis.fetch = originalFetch
  }

  assert.deepEqual(calls.map(({ method, path }) => [method, path]), [
    ['GET', '/api/queue'],
    ['POST', '/api/queue'],
    ['POST', '/api/queue/play-next'],
    ['PUT', '/api/queue/reorder'],
    ['DELETE', '/api/queue/item%2Fwith%20space'],
    ['DELETE', '/api/queue'],
  ])
  assert.deepEqual(JSON.parse(calls[1].body!), { songId: 'song-id' })
  assert.deepEqual(JSON.parse(calls[2].body!), { songId: 'next-song' })
  assert.deepEqual(JSON.parse(calls[3].body!), { itemIds: ['item-2', 'item-1'] })
})
