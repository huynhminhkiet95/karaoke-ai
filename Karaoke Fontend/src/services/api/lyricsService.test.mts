import assert from 'node:assert/strict'
import test from 'node:test'
import { lyricsService } from './lyricsService.ts'

test('lyrics client sends manual add, delete, and reorder operations to the API', async () => {
  const calls: { path: string; method: string; body?: string }[] = []
  const originalFetch = globalThis.fetch
  globalThis.fetch = async (input, init) => {
    const url = new URL(String(input), 'http://studio.local')
    const method = init?.method ?? 'GET'
    calls.push({ path: url.pathname, method, body: typeof init?.body === 'string' ? init.body : undefined })
    return method === 'DELETE'
      ? new Response(null, { status: 204 })
      : Response.json({ data: [] }, { status: method === 'POST' ? 201 : 200 })
  }

  const lyric = {
    text: 'Manual line',
    originalText: 'Manual line',
    correctedText: 'Manual line',
    confidenceScore: null,
    alternativeSuggestions: [],
    needsReview: false,
    correctionReason: null,
    needsAlignment: false,
    startTime: 3.5,
    endTime: 6.25,
    sequence: 0,
    words: [],
  }

  try {
    await lyricsService.addLine('song/one', lyric)
    await lyricsService.deleteLine('song/one', 'lyric two')
    await lyricsService.reorderLines('song/one', ['lyric-two', 'lyric-one'])
  } finally {
    globalThis.fetch = originalFetch
  }

  assert.deepEqual(calls.map(({ method, path }) => [method, path]), [
    ['POST', '/api/songs/song%2Fone/lyrics'],
    ['DELETE', '/api/songs/song%2Fone/lyrics/lyric%20two'],
    ['PUT', '/api/songs/song%2Fone/lyrics/order'],
  ])
  assert.deepEqual(JSON.parse(calls[0].body!), lyric)
  assert.deepEqual(JSON.parse(calls[2].body!), { lyricIds: ['lyric-two', 'lyric-one'] })
})
