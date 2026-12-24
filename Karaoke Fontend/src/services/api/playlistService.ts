import { apiClient } from './apiClient'
import type { ApiPlaylist } from '../../types/api'

export type PlaylistInput = {
  name: string
  description?: string
  coverImage?: string
  songIds?: string[]
}

export const playlistService = {
  list() {
    return apiClient.get<ApiPlaylist[]>('/api/playlists')
  },
  create(input: PlaylistInput) {
    return apiClient.post<ApiPlaylist>('/api/playlists', input)
  },
  update(id: string, input: PlaylistInput) {
    return apiClient.put<ApiPlaylist>(`/api/playlists/${encodeURIComponent(id)}`, input)
  },
  delete(id: string) {
    return apiClient.delete(`/api/playlists/${encodeURIComponent(id)}`)
  },
  addSongs(id: string, songIds: string[]) {
    return apiClient.post<ApiPlaylist>(`/api/playlists/${encodeURIComponent(id)}/songs`, { songIds })
  },
  removeSong(id: string, songId: string) {
    return apiClient.delete(`/api/playlists/${encodeURIComponent(id)}/songs/${encodeURIComponent(songId)}`)
  },
}
