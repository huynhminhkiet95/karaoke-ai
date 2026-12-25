import assert from 'node:assert/strict'
import test from 'node:test'
import { youtubeService } from './youtubeService.ts'

test('YouTube search appends a hidden karaoke term and requests up to twenty results', async () => {
  const originalFetch = globalThis.fetch
  let requestedUrl = ''
  globalThis.fetch = async input => {
    requestedUrl = String(input)
    return Response.json({ data: [] })
  }

  try {
    await youtubeService.search('Perfect', undefined, 20)
  } finally {
    globalThis.fetch = originalFetch
  }

  const url = new URL(requestedUrl, 'http://studio.local')
  assert.equal(url.searchParams.get('q'), 'Perfect karaoke')
  assert.equal(url.searchParams.get('maxResults'), '20')
})

test('YouTube search does not duplicate an existing karaoke term', async () => {
  const originalFetch = globalThis.fetch
  let requestedUrl = ''
  globalThis.fetch = async input => {
    requestedUrl = String(input)
    return Response.json({ data: [] })
  }

  try {
    await youtubeService.search('Perfect karaoke')
  } finally {
    globalThis.fetch = originalFetch
  }

  assert.equal(new URL(requestedUrl, 'http://studio.local').searchParams.get('q'), 'Perfect karaoke')
})
