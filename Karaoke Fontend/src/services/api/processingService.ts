import { apiClient } from './apiClient'
import type { ApiJob } from '../../types/api'

export const processingService = {
  list(limit = 50) {
    return apiClient.get<ApiJob[]>(`/api/jobs?limit=${limit}`)
  },
  get(id: string) {
    return apiClient.get<ApiJob>(`/api/jobs/${encodeURIComponent(id)}`)
  },
  start(songId: string) {
    return apiClient.post<ApiJob>(`/api/songs/${encodeURIComponent(songId)}/process`, { jobType: 'SeparateAndTranscribe' })
  },
  cancel(id: string) {
    return apiClient.post<ApiJob>(`/api/jobs/${encodeURIComponent(id)}/cancel`)
  },
}
