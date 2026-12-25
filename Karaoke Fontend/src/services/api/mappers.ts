import { parseYoutube, type Job, type Playlist, type Song } from '../../studio/service'
import type { ApiJob, ApiPlaylist, ApiSong } from '../../types/api'

function artworkIndex(id: string) {
  let hash = 0
  for (const character of id)
    hash = (hash * 31 + character.charCodeAt(0)) >>> 0
  return hash % 8
}

export function mapSong(song: ApiSong): Song {
  const videoId = song.sourceUrl ? parseYoutube(song.sourceUrl) ?? undefined : undefined
  const hasUploadedAudio = song.tracks.some(track => track.trackType === 'Original')
  const status: Song['status'] = song.sourceType === 'YouTube' && !hasUploadedAudio ? 'Preview'
    : song.status === 'Queued' ? 'In queue'
      : song.status === 'Ready' ? 'Ready'
        : song.status === 'Processing' ? 'Processing'
          : song.status === 'Failed' ? 'Failed'
            : 'Uploaded'
  return {
    id: song.id,
    title: song.title,
    artist: song.artist,
    duration: song.duration,
    art: artworkIndex(song.id),
    genre: videoId && hasUploadedAudio ? 'YouTube + Audio' : song.sourceType === 'YouTube' ? 'YouTube' : 'Upload',
    status,
    sourceType: song.sourceType,
    isFavorite: song.isFavorite,
    playCount: song.playCount,
    sourceUrl: song.sourceUrl ?? undefined,
    thumbnailUrl: song.thumbnailUrl ?? undefined,
    addedAt: song.createdAt,
    tracks: song.tracks,
    videoId,
  }
}

export function mapPlaylist(playlist: ApiPlaylist): Playlist {
  return {
    id: playlist.id,
    title: playlist.name,
    description: playlist.description ?? '',
    art: artworkIndex(playlist.id),
    coverImage: playlist.coverImage ?? undefined,
    songs: playlist.songIds,
  }
}

export function mapJob(job: ApiJob): Job {
  return {
    id: job.id,
    songId: job.songId,
    progress: job.progress,
    currentStep: job.currentStep,
    status: job.status,
    errorMessage: job.errorMessage ?? undefined,
  }
}
