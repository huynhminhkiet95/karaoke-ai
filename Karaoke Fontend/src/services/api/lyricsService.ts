import { apiClient } from './apiClient.ts'
import type {
  ApiLyric,
  ApiLyricsCorrectionSession,
  ApiLyricsVersion,
  ApiRecognizedLyric,
  ApiReferenceLyrics,
} from '../../types/api'

export const lyricsService = {
  list(songId: string, signal?: AbortSignal) {
    return apiClient.get<ApiLyric[]>(`/api/songs/${encodeURIComponent(songId)}/lyrics`, signal)
  },
  replace(songId: string, lyrics: Omit<ApiLyric, 'id'>[]) {
    return apiClient.put<ApiLyric[]>(`/api/songs/${encodeURIComponent(songId)}/lyrics`, { lyrics })
  },
  addLine(songId: string, lyric: Omit<ApiLyric, 'id'>) {
    return apiClient.post<ApiLyric>(`/api/songs/${encodeURIComponent(songId)}/lyrics`, lyric)
  },
  deleteLine(songId: string, lyricId: string) {
    return apiClient.delete(`/api/songs/${encodeURIComponent(songId)}/lyrics/${encodeURIComponent(lyricId)}`)
  },
  reorderLines(songId: string, lyricIds: string[]) {
    return apiClient.put<ApiLyric[]>(`/api/songs/${encodeURIComponent(songId)}/lyrics/order`, { lyricIds })
  },
  updateText(songId: string, lyricId: string, text: string) {
    return apiClient.put<{ lyric: ApiLyric; version: ApiLyricsVersion }>(
      `/api/songs/${encodeURIComponent(songId)}/lyrics/${encodeURIComponent(lyricId)}`,
      { text },
    )
  },
  updateSegment(songId: string, lyricId: string, update: { text?: string; startTime?: number; endTime?: number }) {
    return apiClient.put<{ lyric: ApiLyric; version: ApiLyricsVersion }>(
      `/api/songs/${encodeURIComponent(songId)}/lyrics/${encodeURIComponent(lyricId)}`,
      update,
    )
  },
  recognizeSegment(songId: string, lyricId: string) {
    return apiClient.post<ApiRecognizedLyric>(
      `/api/songs/${encodeURIComponent(songId)}/lyrics/${encodeURIComponent(lyricId)}/recognize`,
    )
  },
  reference(songId: string, signal?: AbortSignal) {
    return apiClient.get<ApiReferenceLyrics | null>(`/api/songs/${encodeURIComponent(songId)}/lyrics/reference`, signal)
  },
  saveReference(songId: string, content: string, sourceName?: string) {
    return apiClient.post<ApiReferenceLyrics>(`/api/songs/${encodeURIComponent(songId)}/lyrics/reference`, { content, sourceName })
  },
  compare(songId: string, referenceLyricsId: string) {
    return apiClient.post<ApiLyricsCorrectionSession>(`/api/songs/${encodeURIComponent(songId)}/lyrics/compare`, { referenceLyricsId })
  },
  analyze(songId: string, sessionId: string) {
    return apiClient.post<ApiLyricsCorrectionSession>(`/api/songs/${encodeURIComponent(songId)}/lyrics/corrections/analyze`, { sessionId })
  },
  decisions(songId: string, sessionId: string, decisions: { itemId: string; status: 'Accepted' | 'Rejected'; suggestedText?: string }[]) {
    return apiClient.put<ApiLyricsCorrectionSession>(
      `/api/songs/${encodeURIComponent(songId)}/lyrics/corrections/${encodeURIComponent(sessionId)}/decisions`,
      { decisions },
    )
  },
  apply(songId: string, sessionId: string) {
    return apiClient.post<{ lyrics: ApiLyric[]; version: ApiLyricsVersion }>(
      `/api/songs/${encodeURIComponent(songId)}/lyrics/corrections/${encodeURIComponent(sessionId)}/apply`,
    )
  },
  versions(songId: string, signal?: AbortSignal) {
    return apiClient.get<ApiLyricsVersion[]>(`/api/songs/${encodeURIComponent(songId)}/lyrics/versions`, signal)
  },
  restore(songId: string, versionId: string) {
    return apiClient.post<{ lyrics: ApiLyric[]; version: ApiLyricsVersion }>(
      `/api/songs/${encodeURIComponent(songId)}/lyrics/restore/${encodeURIComponent(versionId)}`,
    )
  },
}
