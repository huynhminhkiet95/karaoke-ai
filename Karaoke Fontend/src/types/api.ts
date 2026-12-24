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
  createdAt: string
  updatedAt: string
  tracks: ApiTrack[]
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
  startTime: number
  endTime: number
  sequence: number
  words: { text: string; startTime: number; endTime: number }[]
}

export type ApiYouTubeMetadata = {
  videoId: string
  title: string
  artist: string
  thumbnailUrl: string
}

export type ProcessingEvent = {
  jobId: string
  songId: string
  progress: number
  currentStep: string
  status: ApiJob['status']
  errorMessage?: string | null
}
