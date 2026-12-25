export type ApiPage<T> = {
  items: T[]
  total: number
  offset: number
  limit: number
}

export type ApiTrack = {
  id: string
  trackType: 'Original' | 'Vocal' | 'Instrumental'
  duration: number
  streamUrl: string
}

export type ApiSong = {
  id: string
  title: string
  artist: string
  thumbnailUrl?: string | null
  sourceType: 'Upload' | 'YouTube'
  sourceUrl?: string | null
  duration: number
  status: string
  isFavorite: boolean
  playCount: number
  createdAt: string
  updatedAt: string
  tracks: ApiTrack[]
}

export type ApiPlaybackQueueItem = {
  id: string
  songId: string
  sortOrder: number
  song: ApiSong
}

export type ApiPlaylist = {
  id: string
  name: string
  description?: string | null
  coverImage?: string | null
  createdAt: string
  songIds: string[]
}

export type ApiJob = {
  id: string
  songId: string
  jobType: string
  status: 'Queued' | 'Processing' | 'Completed' | 'Failed' | 'Cancelled'
  progress: number
  currentStep: string
  errorMessage?: string | null
  createdAt: string
  startedAt?: string | null
  completedAt?: string | null
}

export type ApiLyric = {
  id: string
  text: string
  originalText: string
  correctedText: string
  confidenceScore: number | null
  alternativeSuggestions: string[]
  needsReview: boolean
  correctionReason: string | null
  needsAlignment: boolean
  startTime: number
  endTime: number
  sequence: number
  words: { text: string; startTime: number; endTime: number }[]
}

export type ApiRecognizedLyric = {
  lyricId: string
  recognizedText: string
  model: string
  language: string
  startTime: number
  endTime: number
}

export type ApiReferenceLyrics = {
  id: string
  content: string
  sourceName: string | null
  createdAt: string
}

export type ApiLyricsCorrectionItem = {
  id: string
  sequence: number
  originalText: string
  referenceText: string
  suggestedText: string
  errorType: string
  confidenceScore: number | null
  reason: string
  startPosition: number
  endPosition: number
  startToken: number
  originalTokenCount: number
  status: 'Pending' | 'Accepted' | 'Rejected'
}

export type ApiLyricsCorrectionSession = {
  id: string
  referenceLyricsId: string
  status: string
  createdAt: string
  completedAt: string | null
  suggestions: ApiLyricsCorrectionItem[]
}

export type ApiLyricsVersion = {
  id: string
  versionNumber: number
  versionType: string
  isVerified: boolean
  createdAt: string
  lyrics: Omit<ApiLyric, 'id'>[]
}

export type ApiYouTubeMetadata = {
  videoId: string
  title: string
  artist: string
  thumbnailUrl: string
}

export type ApiYouTubeConfig = {
  searchConfigured: boolean
}

export type ApiYouTubeSearchResult = ApiYouTubeMetadata

export type ProcessingEvent = {
  jobId: string
  songId: string
  progress: number
  currentStep: string
  status: ApiJob['status']
  errorMessage?: string | null
}
