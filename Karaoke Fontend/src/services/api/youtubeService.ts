import { apiClient } from './apiClient.ts'
import type { ApiYouTubeConfig, ApiYouTubeMetadata, ApiYouTubeSearchResult } from '../../types/api'

export const youtubeService = {
  config(signal?: AbortSignal) {
    return apiClient.get<ApiYouTubeConfig>('/api/youtube/config', signal)
  },
  search(query: string, signal?: AbortSignal, maxResults = 20) {
    const trimmed = query.trim()
    const searchTerm = /\bkaraoke\b/i.test(trimmed) ? trimmed : `${trimmed} karaoke`
    const parameters = new URLSearchParams({
      q: searchTerm,
      maxResults: String(Math.min(25, Math.max(1, maxResults))),
    })
    return apiClient.get<ApiYouTubeSearchResult[]>(`/api/youtube/search?${parameters}`, signal)
  },
  metadata(url: string, signal?: AbortSignal) {
    return apiClient.post<ApiYouTubeMetadata>('/api/youtube/metadata', { url }, signal)
  },
  videoMetadata(videoId: string, signal?: AbortSignal) {
    return apiClient.get<ApiYouTubeMetadata>(`/api/youtube/videos/${encodeURIComponent(videoId)}`, signal)
  },
}
