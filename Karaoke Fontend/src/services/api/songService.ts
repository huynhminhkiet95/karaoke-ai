import { apiClient } from './apiClient'
import type { ApiPage, ApiSong, ApiTrack } from '../../types/api'

export const songService = {
  list(search = '', offset = 0, limit = 100, sort?: 'popular' | 'title' | 'duration', signal?: AbortSignal) {
    const query = new URLSearchParams({ offset: String(offset), limit: String(limit) })
    if (search.trim())
      query.set('search', search.trim())
    if (sort)
      query.set('sort', sort)
    return apiClient.get<ApiPage<ApiSong>>(`/api/songs?${query}`, signal)
  },
  recent(limit = 20) {
    return apiClient.get<ApiSong[]>(`/api/songs/recent?limit=${limit}`)
  },
  get(id: string) {
    return apiClient.get<ApiSong>(`/api/songs/${encodeURIComponent(id)}`)
  },
  upload(file: File, title = '', artist = '', youtubeUrl?: string) {
    const form = new FormData()
    form.set('file', file)
    if (title.trim())
      form.set('title', title.trim())
    if (artist.trim())
      form.set('artist', artist.trim())
    if (youtubeUrl)
      form.set('youtubeUrl', youtubeUrl)
    return apiClient.post<ApiSong>('/api/songs', form)
  },
  addYouTube(url: string) {
    return apiClient.post<ApiSong>('/api/songs/youtube', { url })
  },
  delete(id: string) {
    return apiClient.delete(`/api/songs/${encodeURIComponent(id)}`)
  },
  setFavorite(id: string, isFavorite: boolean) {
    return apiClient.put<ApiSong>(`/api/songs/${encodeURIComponent(id)}/favorite`, { isFavorite })
  },
  recordPlay(id: string) {
    return apiClient.post(`/api/songs/${encodeURIComponent(id)}/play`)
  },
  tracks(id: string) {
    return apiClient.get<ApiTrack[]>(`/api/songs/${encodeURIComponent(id)}/tracks`)
  },
}
