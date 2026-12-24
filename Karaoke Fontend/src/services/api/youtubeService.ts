import { apiClient } from './apiClient'
import type { ApiYouTubeMetadata } from '../../types/api'

export const youtubeService = {
  metadata(url: string, signal?: AbortSignal) {
    return apiClient.post<ApiYouTubeMetadata>('/api/youtube/metadata', { url }, signal)
  },
}
