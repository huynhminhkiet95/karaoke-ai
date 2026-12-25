import { apiClient } from './apiClient.ts'
import type { ApiPlaybackQueueItem } from '../../types/api'

export const playbackQueueService = {
  list(signal?: AbortSignal) {
    return apiClient.get<ApiPlaybackQueueItem[]>('/api/queue', signal)
  },
  add(songId: string) {
    return apiClient.post<ApiPlaybackQueueItem[]>('/api/queue', { songId })
  },
  playNext(songId: string) {
    return apiClient.post<ApiPlaybackQueueItem[]>('/api/queue/play-next', { songId })
  },
  reorder(itemIds: string[]) {
    return apiClient.put<ApiPlaybackQueueItem[]>('/api/queue/reorder', { itemIds })
  },
  remove(itemId: string) {
    return apiClient.delete<ApiPlaybackQueueItem[]>(`/api/queue/${encodeURIComponent(itemId)}`)
  },
  clear() {
    return apiClient.delete('/api/queue')
  },
}
