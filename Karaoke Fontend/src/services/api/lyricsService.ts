import { apiClient } from './apiClient'
import type { ApiLyric } from '../../types/api'

export const lyricsService = {
  list(songId: string) {
    return apiClient.get<ApiLyric[]>(`/api/songs/${encodeURIComponent(songId)}/lyrics`)
  },
  replace(songId: string, lyrics: Omit<ApiLyric, 'id'>[]) {
    return apiClient.put<ApiLyric[]>(`/api/songs/${encodeURIComponent(songId)}/lyrics`, { lyrics })
  },
}
