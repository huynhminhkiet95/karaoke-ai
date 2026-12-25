import { createContext, lazy, Suspense, useCallback, useContext, useEffect, useRef, useState, type CSSProperties, type FormEvent, type ReactNode } from 'react'
import { createBrowserRouter, Link, NavLink, Outlet, RouterProvider, useLocation, useNavigate, useParams } from 'react-router'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { Activity, ArrowDown, ArrowDownUp, ArrowUp, ArrowUpRight, AudioLines, Check, CheckCircle2, ChevronRight, Clapperboard as Youtube, Disc3, Headphones, Heart, History, House, LibraryBig, ListMusic, Maximize, Menu, Mic2, Minimize, Music2, Pause, Play, Plus, Repeat2, Search, Settings2, Shuffle, SkipBack, SkipForward, SlidersHorizontal, Sparkles, Trash2, Volume2, VolumeX, X } from 'lucide-react'
import { AudioMixer, defaults, lyricAt, mixerControls, parseYoutube, stages, time, type Job, type Lyric, type Mix, type MixKey, type Playlist, type Song } from './studio/service'
import { lyricsService } from './services/api/lyricsService'
import { mapJob, mapPlaylist, mapSong } from './services/api/mappers'
import { playlistService } from './services/api/playlistService'
import { processingService } from './services/api/processingService'
import { playbackQueueService } from './services/api/playbackQueueService'
import { songService } from './services/api/songService'
import { youtubeService } from './services/api/youtubeService'
import { apiUrl } from './config/env'
import { ProcessingHubClient } from './services/signalr/processingHub'
import type { ApiLyric, ApiLyricsCorrectionItem, ApiLyricsCorrectionSession, ApiLyricsVersion, ApiPlaybackQueueItem, ApiYouTubeSearchResult, ProcessingEvent } from './types/api'
import { LocaleProvider, useLocale } from './i18n'
import { dropQueueItem as dropQueueOrder, moveQueueItem as moveQueueOrder } from './studio/queueOrdering'
import type { YouTubePlayerControls } from './studio/YouTubeEmbed'

const YouTubeEmbed = lazy(() => import('./studio/YouTubeEmbed'))

const panel = 'rounded-2xl border border-edge bg-glass/80'
const lyricTokens = (value: string) => value.trim().split(/\s+/).filter(Boolean)

function editLyricText(line: Lyric, text: string): Lyric {
  const previousTokens = lyricTokens(line.text)
  const tokens = lyricTokens(text)
  const baselineTokens = lyricTokens(line.originalText || line.text)
  const changedTokens = tokens.reduce((count, token, index) => count + Number(token !== baselineTokens[index]), 0)
  const needsAlignment = line.needsAlignment || tokens.length !== previousTokens.length ||
    tokens.length !== baselineTokens.length || changedTokens > 1
  const words = !needsAlignment && line.words.length === tokens.length
    ? line.words.map((word, index) => ({ ...word, text: tokens[index] }))
    : []
  return { ...line, text, correctedText: text, words, needsAlignment }
}
const primary = 'inline-flex min-h-11 shrink-0 items-center justify-center gap-2 rounded-lg bg-laser px-4 font-semibold text-space transition hover:bg-[#87f3ff]'
const secondary = 'inline-flex min-h-11 items-center justify-center gap-2 rounded-lg border border-edge bg-[#141a2e] px-4 font-medium text-[#e3ebfc] transition hover:border-laser/50 hover:text-laser'
const iconButton = 'inline-flex size-11 shrink-0 items-center justify-center rounded-lg text-mute transition hover:bg-white/5 hover:text-laser'
const field = 'min-h-11 min-w-0 rounded-lg border border-edge bg-[#101526] px-3 text-sm text-white placeholder:text-mute'
const nav = [
  { section: 'WORKSPACE', links: [{ to: '/', label: 'Home', icon: House }, { to: '/explore', label: 'Explore', icon: Youtube }, { to: '/library', label: 'My Library', icon: LibraryBig }, { to: '/playlists', label: 'Playlists', icon: ListMusic }] },
  { section: 'STUDIO', links: [{ to: '/studio', label: 'AI Studio', icon: Sparkles }, { to: '/preview', label: 'Preview', icon: AudioLines }, { to: '/karaoke', label: 'Karaoke Player', icon: Mic2 }, { to: '/mixer', label: 'Audio Control', icon: SlidersHorizontal }] },
]
const youtubeCategories = [
  { id: 'hot', label: 'Hot music', query: 'nhạc hot' },
  { id: 'youth', label: 'Vietnamese pop', query: 'nhạc trẻ' },
  { id: '80s90s', label: '80s and 90s', query: 'nhạc 8x 9x' },
  { id: 'rap', label: 'Rap', query: 'nhạc rap' },
  { id: 'red', label: 'Red music', query: 'nhạc đỏ' },
  { id: 'revolutionary', label: 'Revolutionary music', query: 'nhạc cách mạng' },
  { id: 'bolero', label: 'Yellow music', query: 'nhạc vàng' },
]

function useStudioState() {
  const [songs, setSongs] = useState<Song[]>([])
  const [queue, setQueue] = useState<ApiPlaybackQueueItem[]>([])
  const [lists, setLists] = useState<Playlist[]>([])
  const [favorites, setFavorites] = useState<string[]>([])
  const [recent, setRecent] = useState<string[]>([])
  const [jobs, setJobs] = useState<Job[]>([])
  const [songId, setSongId] = useState('')
  const [position, setPosition] = useState(0)
  const [playing, setPlaying] = useState(false)
  const [playbackLoading, setPlaybackLoading] = useState(false)
  const [volume, setVolume] = useState(72)
  const [mix, setMix] = useState<Mix>(defaults)
  const [query, setQuery] = useState('')
  const [lyrics, setLyrics] = useState<Lyric[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [repeat, setRepeat] = useState(false)
  const [shuffle, setShuffle] = useState(false)
  const [effects, setEffects] = useState(true)
  const [immersive, setImmersive] = useState(false)
  const [videoAutoplay, setVideoAutoplay] = useState(false)
  const [videoPlaybackKey, setVideoPlaybackKey] = useState(0)
  const audio = useRef(new AudioMixer())
  const youtubePlayer = useRef<YouTubePlayerControls | null>(null)
  const instrumentalElement = useRef<HTMLAudioElement>(null)
  const vocalElement = useRef<HTMLAudioElement>(null)
  const clock = useRef(position)
  const request = useRef(0)
  const queueMutation = useRef<Promise<void>>(Promise.resolve())
  const queueRevision = useRef(0)
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const emptySong: Song = { id: '', title: 'No songs uploaded', artist: '', duration: 0, art: 0, genre: '', status: 'Uploaded', sourceType: 'Upload', isFavorite: false, playCount: 0, tracks: [] }
  const song = songs.find(item => item.id === songId) ?? emptySong
  const activeJob = jobs.find(job => job.status === 'Processing')
    ?? [...jobs].reverse().find(job => job.status === 'Queued')
  const processing = !!activeJob

  function seek(value: number) {
    clock.current = value
    setPosition(value)
    if (song.sourceType === 'YouTube')
      youtubePlayer.current?.seekTo(value, true)
    else
      audio.current.seek(value)
  }
  function notify(message: string) {
    setNotice(message)
    if (noticeTimer.current) clearTimeout(noticeTimer.current)
    noticeTimer.current = setTimeout(() => setNotice(''), 2600)
  }
  function mutateQueue(operation: (items: ApiPlaybackQueueItem[]) => Promise<void>): Promise<boolean> {
    const revision = ++queueRevision.current
    const mutation = queueMutation.current.then(async () => {
      const current = await playbackQueueService.list()
      await operation(current)
      const updated = await playbackQueueService.list()
      if (revision === queueRevision.current) {
        setQueue(updated)
        setError('')
      }
    })
    queueMutation.current = mutation.catch(async reason => {
      setError(reason instanceof Error ? reason.message : 'The playback queue could not be updated.')
      try {
        const current = await playbackQueueService.list()
        if (revision === queueRevision.current)
          setQueue(current)
      } catch {
        // Keep the last known queue visible if the API is still unavailable.
      }
    })
    return mutation.then(() => true, () => false)
  }
  function recordPlay(id: string) {
    setRecent(ids => [id, ...ids.filter(item => item !== id)])
    void songService.recordPlay(id).catch(reason => {
      setError(reason instanceof Error ? reason.message : 'The recent-play history could not be saved.')
    })
  }
  async function play(target = song) {
    const invocation = ++request.current
    if (target.sourceType === 'YouTube') {
      if (target.videoId) {
        youtubePlayer.current = null
        setVideoAutoplay(true)
        setVideoPlaybackKey(key => key + 1)
        clock.current = 0
        setPosition(0)
        setError('')
        recordPlay(target.id)
      } else {
        setError('This YouTube entry does not have a valid video preview.')
      }
      setPlaying(false)
      setPlaybackLoading(false)
      return
    }
    setPlaybackLoading(true)
    try {
      await audio.current.start(target, mix, volume, clock.current, instrumentalElement.current, vocalElement.current, () => invocation === request.current)
      if (invocation !== request.current) return
      setPlaying(true)
      setPlaybackLoading(false)
      setError('')
      recordPlay(target.id)
    } catch (reason) {
      if (invocation !== request.current) return
      setPlaying(false)
      setPlaybackLoading(false)
      setError(reason instanceof Error ? reason.message : 'Audio playback could not be started.')
    }
  }
  function pause() {
    request.current++
    if (song.sourceType === 'YouTube')
      youtubePlayer.current?.pauseVideo()
    setPlaying(false)
    setPlaybackLoading(false)
    audio.current.silence()
  }
  function select(target: Song, autoplay = true) {
    pause()
    clock.current = 0
    setPosition(0)
    audio.current.seek(0)
    setVideoAutoplay(false)
    setSongId(target.id)
    if (autoplay) void play(target)
  }
  async function addToQueue(id: string | Song, next = false) {
    const target = typeof id === 'string' ? songs.find(item => item.id === id) : id
    if (!target) return false
    setSongs(items => items.some(item => item.id === target.id) ? items : [target, ...items])
    const added = await mutateQueue(() => next
      ? playbackQueueService.playNext(target.id).then(() => undefined)
      : playbackQueueService.add(target.id).then(() => undefined))
    if (added)
      notify(next ? `“${target.title}” will play next.` : `“${target.title}” added to the queue.`)
    return added
  }
  async function removeFromQueue(id: string, showNotice = true) {
    let title = ''
    const removed = await mutateQueue(async items => {
      const item = items.find(entry => entry.id === id)
      if (item)
        title = item.song.title
      await playbackQueueService.remove(id)
    })
    if (removed && showNotice && title)
      notify(`“${title}” removed from the queue.`)
    return removed
  }
  async function clearQueue() {
    await mutateQueue(() => playbackQueueService.clear())
  }
  async function moveQueueItem(id: string, direction: -1 | 1) {
    const reordered = await mutateQueue(async items => {
      const order = moveQueueOrder(items.map(item => item.id), id, direction)
      if (order.some((itemId, index) => itemId !== items[index]?.id))
        await playbackQueueService.reorder(order)
    })
    if (reordered)
      notify('Queue order updated.')
  }
  async function dropQueueItem(sourceId: string, targetId: string) {
    const reordered = await mutateQueue(async items => {
      const order = dropQueueOrder(items.map(item => item.id), sourceId, targetId)
      if (order.some((itemId, index) => itemId !== items[index]?.id))
        await playbackQueueService.reorder(order)
    })
    if (reordered)
      notify('Queue order updated.')
  }
  function toggle() {
    if (playing) pause()
    else if (song.sourceType === 'YouTube' && youtubePlayer.current) {
      if (clock.current >= song.duration) seek(0)
      youtubePlayer.current.playVideo()
    } else {
      if (clock.current >= song.duration) seek(0)
      void play()
    }
  }
  function onYouTubePlayerReady(player: YouTubePlayerControls | null) {
    youtubePlayer.current = player
    if (!player) return
    if (volume === 0)
      player.mute()
    else {
      player.unMute()
      player.setVolume(volume)
    }
    if (videoAutoplay)
      player.playVideo()
  }
  function onYouTubePlaybackStateChange(state: number) {
    setPlaying(state === 1)
  }
  function onYouTubeTimeUpdate(currentTime: number, duration: number) {
    const currentPosition = Number(currentTime.toFixed(1))
    if (currentPosition !== clock.current) {
      clock.current = currentPosition
      setPosition(currentPosition)
    }
    if (duration > 0 && Number.isFinite(duration) && Math.abs(song.duration - duration) > 0.5)
      setSongs(items => items.map(item => item.id === song.id ? { ...item, duration } : item))
  }
  function skip(direction: number) {
    if (direction > 0 && queue.length > 0) {
      const entry = queue[0]
      const target = songs.find(item => item.id === entry.songId) ?? mapSong(entry.song)
      void removeFromQueue(entry.id, false).then(removed => {
        if (removed) {
          notify(`Playing “${target.title}” from the queue.`)
          select(target, true)
        }
      })
      return
    }
    const tracks = songs.filter(item => item.sourceType === 'YouTube' ? !!item.videoId : item.tracks.length > 0)
    if (tracks.length === 0) return
    const index = tracks.findIndex(s => song.id === s.id)
    const delta = shuffle && tracks.length > 1 ? 1 + Math.floor(Math.random() * (tracks.length - 1)) : direction
    select(tracks[(index + delta + tracks.length) % tracks.length], playing)
  }
  const refresh = useCallback(async () => {
    setLoading(true)
    const queueVersion = queueRevision.current
    try {
      const [songPage, playlists, recentJobs, recentSongs, persistedQueue] = await Promise.all([
        songService.list('', 0, 100),
        playlistService.list(),
        processingService.list(100),
        songService.recent(100),
        playbackQueueService.list(),
      ])
      const songsById = new Map<string, Song>()
      for (const item of [...songPage.items.map(mapSong), ...persistedQueue.map(item => mapSong(item.song))])
        songsById.set(item.id, item)
      const nextSongs = [...songsById.values()]
      setSongs(nextSongs)
      if (queueVersion === queueRevision.current)
        setQueue(persistedQueue)
      setFavorites(nextSongs.filter(item => item.isFavorite).map(item => item.id))
      setRecent(recentSongs.map(item => item.id))
      setSongId(current => nextSongs.some(item => item.id === current) ? current : nextSongs[0]?.id ?? '')
      setLists(playlists.map(mapPlaylist))
      setJobs(recentJobs.map(mapJob))
      setError('')
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'The studio API is unavailable.')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { void refresh() }, [refresh])
  useEffect(() => {
    audio.current.configure(mix, volume)
    if (song.sourceType === 'YouTube' && youtubePlayer.current) {
      if (volume === 0)
        youtubePlayer.current.mute()
      else {
        youtubePlayer.current.unMute()
        youtubePlayer.current.setVolume(volume)
      }
    }
  }, [mix, song.sourceType, volume])
  useEffect(() => {
    if (!song.id) {
      setLyrics([])
      return
    }
    const controller = new AbortController()
    setLyrics([])
    lyricsService.list(song.id, controller.signal).then(setLyrics).catch(reason => {
      if (!controller.signal.aborted)
        setError(reason instanceof Error ? reason.message : 'Lyrics could not be loaded.')
    })
    return () => controller.abort()
  }, [song.id])

  useEffect(() => {
    if (!activeJob) return
    const hub = new ProcessingHubClient()
    const mergeEvent = (event: ProcessingEvent) => {
      setJobs(items => {
        const existing = items.find(item => item.id === event.jobId)
        const next: Job = {
          id: event.jobId,
          songId: event.songId,
          progress: event.progress,
          currentStep: event.currentStep,
          status: event.status,
          errorMessage: event.errorMessage ?? undefined,
        }
        return existing ? items.map(item => item.id === next.id ? next : item) : [next, ...items]
      })
      if (event.status === 'Completed' || event.status === 'Failed' || event.status === 'Cancelled')
        void refresh()
    }
    hub.start(activeJob.id, {
      onEvent: (_name, event) => mergeEvent(event),
      onConnection: (connected, reconnected) => {
        if (!connected) setError('Processing updates disconnected; reconnecting…')
        if (connected) {
          processingService.get(activeJob.id).then(job => {
            setJobs(items => items.map(item => item.id === job.id ? mapJob(job) : item))
          }).catch(reason => {
            setError(reason instanceof Error ? reason.message : 'The processing state could not be refreshed.')
          })
          if (reconnected) void refresh()
        }
      },
    })
    return () => hub.stop()
  }, [activeJob?.id, refresh])

  async function favorite(id: string) {
    const current = songs.find(item => item.id === id)
    if (!current) return
    try {
      const updated = mapSong(await songService.setFavorite(id, !favorites.includes(id)))
      setSongs(items => items.map(item => item.id === id ? updated : item))
      setFavorites(ids => updated.isFavorite ? [...new Set([...ids, id])] : ids.filter(item => item !== id))
      setError('')
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'The favorite state could not be saved.')
    }
  }
  async function deleteSong(id: string) {
    try {
      if (song.id === id) pause()
      await songService.delete(id)
      setFavorites(ids => ids.filter(item => item !== id))
      setRecent(ids => ids.filter(item => item !== id))
      await refresh()
      setError('')
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'The song could not be deleted.')
    }
  }
  async function enqueue(id: string) {
    try {
      const job = await processingService.start(id)
      setJobs(entries => [mapJob(job), ...entries.filter(item => item.id !== job.id)])
      setSongs(entries => entries.map(item => item.id === id ? { ...item, status: 'In queue' } : item))
      setError('')
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'The processing request failed.')
    }
  }
  async function cancelJob(id: string) {
    try {
      const job = await processingService.cancel(id)
      setJobs(entries => entries.map(item => item.id === id ? mapJob(job) : item))
      setError('')
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'The processing job could not be cancelled.')
    }
  }
  function onTimeUpdate() {
    if (!song.id || song.sourceType === 'YouTube') return
    const trackId = instrumentalElement.current?.dataset.trackId
    if (!song.tracks.some(track => track.id === trackId)) return
    const current = instrumentalElement.current?.currentTime ?? 0
    clock.current = current
    setPosition(current)
  }
  function onLoadedMetadata() {
    const duration = instrumentalElement.current?.duration
    if (!song.id || song.sourceType === 'YouTube' || !duration || !Number.isFinite(duration)) return
    const trackId = instrumentalElement.current?.dataset.trackId
    if (!song.tracks.some(track => track.id === trackId)) return
    setSongs(items => items.map(item => item.id === song.id ? { ...item, duration } : item))
  }
  async function finishPlayback() {
    const trackId = instrumentalElement.current?.dataset.trackId
    if (repeat) {
      seek(0)
      void play(song)
      return
    }
    const entry = queue[0]
    if (entry) {
      const target = songs.find(item => item.id === entry.songId) ?? mapSong(entry.song)
      const removed = await removeFromQueue(entry.id, false)
      if (removed) {
        notify(`Up next: “${target.title}”.`)
        select(target, true)
        return
      }
    }
    setPosition(song.duration)
    clock.current = song.duration
    pause()
  }
  function onEnded() {
    const trackId = instrumentalElement.current?.dataset.trackId
    if (!song.id || song.sourceType === 'YouTube' || !song.tracks.some(track => track.id === trackId)) return
    void finishPlayback()
  }
  function onVideoEnded() {
    if (song.sourceType === 'YouTube')
      void finishPlayback()
  }
  useEffect(() => () => {
    request.current++
    if (noticeTimer.current) clearTimeout(noticeTimer.current)
    audio.current.dispose()
  }, [])
  return {
    songs, setSongs, queue, setQueue, addToQueue, removeFromQueue, moveQueueItem, dropQueueItem, clearQueue,
    lists, setLists, favorites, favorite, deleteSong, recent, jobs, activeJob, processing,
    enqueue, cancelJob, song, select, position, seek, playing, pause, toggle, skip, volume, setVolume,
    mix, setMix, query, setQuery, repeat, setRepeat, shuffle, setShuffle, effects, setEffects,
    immersive, setImmersive, audio, instrumentalElement, vocalElement, lyrics, setLyrics,
    onYouTubePlayerReady, onYouTubePlaybackStateChange, onYouTubeTimeUpdate,
    videoAutoplay, videoPlaybackKey, playbackLoading, loading, error, setError, notice, notify, refresh, onTimeUpdate, onLoadedMetadata, onEnded, onVideoEnded,
  }
}

const Studio = createContext<ReturnType<typeof useStudioState> | null>(null)
const useStudio = () => useContext(Studio)!
const withQuery = (songs: Song[], query: string) => songs.filter(s => `${s.title} ${s.artist} ${s.genre}`.toLowerCase().includes(query.trim().toLowerCase()))

function Art({ art, className = '', url }: { art: number; className?: string; url?: string }) {
  const [failed, setFailed] = useState('')
  const src = url ?? `/art/cover-${art}.webp`
  return <div className={`relative overflow-hidden bg-[radial-gradient(ellipse_at_top_right,#592b82,#101a30_65%)] ${className}`}>
    <Disc3 aria-hidden className="absolute top-1/2 left-1/2 size-1/3 -translate-1/2 text-violetbeam" />
    {failed !== src && <img src={src} onError={() => setFailed(src)} alt="" className="absolute inset-0 size-full object-cover" />}
  </div>
}

function Wave({ count = 34, live = true, signal = false, className = '' }: { count?: number; live?: boolean; signal?: boolean; className?: string }) {
  const { effects, audio } = useStudio()
  const reduced = useReducedMotion()
  const wrapper = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!signal || !live || !effects || reduced || !wrapper.current) return
    const bars = Array.from(wrapper.current.children) as HTMLElement[]
    const spectrum = new Uint8Array(128)
    let frame = 0
    const draw = () => {
      audio.current.spectrum(spectrum)
      bars.forEach((bar, i) => {
        const band = Math.min(i, bars.length - 1 - i)
        const index = Math.floor((band / (bars.length / 2)) ** 1.4 * 33) + 1
        bar.style.transform = `scaleY(${.1 + spectrum[index] / 255 * 1.25})`
      })
      frame = requestAnimationFrame(draw)
    }
    frame = requestAnimationFrame(draw)
    return () => { cancelAnimationFrame(frame); bars.forEach(bar => { bar.style.transform = '' }) }
  }, [audio, signal, live, effects, reduced])
  return <div ref={wrapper} aria-hidden className={`flex h-16 items-center justify-center gap-[3px] [perspective:400px] ${className}`}>
    {Array.from({ length: count }, (_, i) => {
      const h = 12 + Math.abs(Math.sin(i * .61) * Math.sin(i * .124 + .25)) * 82
      return <span key={i} style={{ height: `${h}%`, color: `hsl(${182 + i / count * 91} 92% 65%)`, animationDelay: `${i * -55}ms`, animationDuration: `${690 + (i % 5) * 110}ms` }} className={`w-[3px] max-w-[7px] flex-1 rounded-full bg-current shadow-[1px_0_8px_currentColor] ${live && effects && !signal ? 'animate-[pulse-bar_1s_ease-in-out_infinite]' : ''}`} />
    })}
  </div>
}

function Sidebar({ close, collapsed = false }: { close: () => void; collapsed?: boolean }) {
  const { loading, error } = useStudio()
  const { t } = useLocale()
  const status = t(loading ? 'Connecting API' : error ? 'API needs attention' : 'API connected')
  return <div className={`flex h-full flex-col pt-6 pb-4 ${collapsed ? 'px-2' : 'px-4'}`}>
    <Link to="/" onClick={close} title={collapsed ? 'AI Karaoke Studio' : undefined} className={`mb-9 flex items-center ${collapsed ? 'justify-center' : 'gap-3 px-2'}`}>
      <span className="grid size-11 shrink-0 place-items-center rounded-xl border border-laser/40 bg-[#102a3c] text-laser shadow-[0_0_24px_#00e5ff25]"><AudioLines size={24} /></span>
      {!collapsed && <span><strong className="block font-display text-lg leading-none font-bold tracking-[.06em]">AI KARAOKE</strong><span className="mt-1 block font-display text-xs font-semibold tracking-[.24em] text-laser">STUDIO 2050</span></span>}
    </Link>
    {nav.map(group => <nav key={group.section} aria-label={group.section} className="mb-5">
      {!collapsed && <p className="mb-2 px-3 text-xs font-semibold tracking-[.16em] text-mute">{t(group.section)}</p>}
      {group.links.map(({ to, label, icon: Icon }) => <NavLink end={to === '/'} key={to} to={to} title={collapsed ? t(label) : undefined} onClick={close} className={({ isActive }) => `mb-1 flex min-h-11 items-center rounded-lg border text-sm font-medium ${collapsed ? 'justify-center px-0' : 'gap-3 px-3'} ${isActive ? 'border-laser/25 bg-laser/10 text-laser shadow-[inset_2px_0_0_#00e5ff]' : 'border-transparent text-mute hover:bg-white/5 hover:text-white'}`}><Icon size={18} /><span className={collapsed ? 'sr-only' : ''}>{t(label)}</span></NavLink>)}
    </nav>)}
    <div className="mt-auto">
      <NavLink to="/settings" title={collapsed ? t('Settings') : undefined} onClick={close} className={({ isActive }) => `flex min-h-11 items-center rounded-lg text-sm ${collapsed ? 'justify-center px-0' : 'gap-3 px-3'} ${isActive ? 'bg-laser/10 text-laser' : 'text-mute hover:text-laser'}`}><Settings2 size={18} /><span className={collapsed ? 'sr-only' : ''}>{t('Settings')}</span></NavLink>
      <div className={`mt-3 rounded-xl border border-edge bg-[#0d1424] ${collapsed ? 'grid place-items-center p-3' : 'p-3'}`} aria-label={collapsed ? status : undefined}><div className="flex items-center gap-2 text-sm font-semibold"><span className={`size-2 shrink-0 rounded-full ${loading ? 'bg-[#ffd166]' : error ? 'bg-[#ff82a4]' : 'bg-[#63f3b2]'}`} />{!collapsed && status}</div>{!collapsed && <p className="mt-1 pl-4 text-xs text-mute">LOCAL STUDIO</p>}</div>
    </div>
  </div>
}

function Shell() {
  const value = useStudioState()
  const { immersive, notice } = value
  const { t } = useLocale()
  const location = useLocation()
  const karaokeRoute = location.pathname === '/karaoke'
  const compactNavigation = false
  const [open, setOpen] = useState(false)
  const navigate = useNavigate()
  const drawer = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const node = drawer.current
    if (open && !node?.open) node?.showModal()
    if (!open && node?.open) node.close()
  }, [open])
  useEffect(() => {
    if (karaokeRoute || !immersive) return
    value.setImmersive(false)
    if (document.fullscreenElement)
      void document.exitFullscreen().catch(reason => value.setError(reason instanceof Error ? reason.message : 'Fullscreen could not be exited.'))
  }, [immersive, karaokeRoute, value.setError, value.setImmersive])
  return <Studio.Provider value={value}>
    <div className="min-h-screen">
      {!immersive && <>
        <aside className={`fixed inset-y-0 left-0 z-20 hidden overflow-auto border-r border-edge/80 bg-[#090d19] pb-[111px] lg:block ${compactNavigation ? 'w-[72px]' : 'w-[220px]'}`}><Sidebar close={() => {}} collapsed={compactNavigation} /></aside>
        <dialog ref={drawer} onClose={() => setOpen(false)} className="fixed inset-y-0 left-0 m-0 h-dvh max-h-none w-[min(84vw,280px)] bg-[#090d19] text-white backdrop:bg-black/70 lg:hidden">
          <button className={`${iconButton} absolute top-0 right-0`} aria-label="Close navigation" onClick={() => setOpen(false)}><X size={18} /></button><Sidebar close={() => setOpen(false)} />
        </dialog>
      </>}
      <div className={immersive ? '' : compactNavigation ? 'lg:ml-[72px]' : 'lg:ml-[220px]'}>
        {!immersive && <header className="flex min-h-[69px] items-center justify-between gap-3 border-b border-edge/80 bg-[#090d19] px-4 sm:px-7 xl:px-8">
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <button className={`${iconButton} -ml-2 lg:hidden`} aria-label="Open navigation" aria-expanded={open} onClick={() => setOpen(true)}><Menu size={22} /></button>
            <form className="flex w-full max-w-[430px] items-center gap-2 rounded-lg border border-edge bg-[#0e1424] px-3 text-mute focus-within:ring-2 focus-within:ring-laser" onSubmit={e => { e.preventDefault(); navigate('/library') }}>
              <Search size={18} className="shrink-0" /><input aria-label={t('Search songs or artists')} placeholder={t('Search songs, artists, playlists...')} className="min-h-11 min-w-0 flex-1 text-sm text-white outline-none placeholder:text-mute focus-visible:outline-none!" value={value.query} onChange={e => value.setQuery(e.target.value)} />
              {value.query ? <button className="grid size-11 shrink-0 place-items-center" type="button" aria-label="Clear search" onClick={() => value.setQuery('')}><X size={16} /></button> : <span aria-hidden className="hidden rounded border border-edge px-1.5 text-xs sm:inline">↵</span>}
            </form>
          </div>
          <div className="flex items-center gap-3 sm:gap-4">
            <span className="hidden items-center gap-2 rounded-full border border-[#24463f] bg-[#103029] px-3 py-1.5 text-xs font-semibold tracking-wider text-[#82f2c3] md:flex"><span className="size-1.5 rounded-full bg-current" />{t(value.loading ? 'CONNECTING' : value.error ? 'API ERROR' : 'API CONNECTED')}</span>
            <Link to="/settings" aria-label="Studio settings" className="grid size-11 shrink-0 place-items-center rounded-full border border-[#514385] bg-[radial-gradient(circle_at_top_left,#394b80,#241739)] text-sm font-semibold text-[#ebdcff]">ST</Link>
          </div>
        </header>}
        <audio ref={value.instrumentalElement} className="hidden" preload="none" onTimeUpdate={value.onTimeUpdate} onLoadedMetadata={value.onLoadedMetadata} onEnded={value.onEnded} />
        <audio ref={value.vocalElement} className="hidden" preload="none" />
        {!immersive && value.error && <p role="alert" className="mx-4 mt-3 rounded-lg border border-[#6d3048] bg-[#351526] px-3 py-2 text-sm text-[#ffb3c8] sm:mx-7 xl:mx-8">{value.error}</p>}
        {!immersive && value.loading && <p role="status" className="mx-4 mt-3 text-xs text-mute sm:mx-7 xl:mx-8">Loading studio data…</p>}
        <main className={immersive ? '' : 'mx-auto max-w-[1840px] px-4 pt-5 pb-[135px] sm:px-7 xl:px-8'}>
          <div className={karaokeRoute ? '' : 'pointer-events-none fixed top-0 -left-[100vw] h-dvh w-screen overflow-hidden opacity-0'} aria-hidden={!karaokeRoute} inert={!karaokeRoute}><Karaoke /></div>
          <div className={karaokeRoute ? 'hidden' : ''}><Outlet /></div>
        </main>
      </div>
        {notice && <p role="status" aria-live="polite" className="fixed top-4 right-4 z-[70] max-w-[min(90vw,360px)] rounded-xl border border-laser/30 bg-[#102136] px-4 py-3 text-sm text-[#c7faff] shadow-[0_12px_42px_#03050a90]">{notice}</p>}
      {!immersive && <MiniPlayer />}
    </div>
  </Studio.Provider>
}

function SectionTitle({ icon: Icon, title, to, label = 'View all' }: { icon: typeof Music2; title: string; to?: string; label?: string }) {
  const { t } = useLocale()
  return <div className="mb-2.5 flex min-h-10 items-center justify-between gap-2">
    <h2 className="flex items-center gap-2.5 font-display text-xl font-bold tracking-tight"><Icon size={19} className="shrink-0 text-laser" />{t(title)}</h2>
    {to && <Link className="inline-flex min-h-11 shrink-0 items-center gap-1 text-sm font-medium text-laser hover:underline" to={to}>{t(label)}<ChevronRight size={15} /></Link>}
  </div>
}

function Status({ status }: { status: Song['status'] }) {
  const { t } = useLocale()
  const failed = status === 'Failed'
  const ready = status === 'Ready'
  const active = status === 'In queue' || status === 'Queued' || status === 'Processing'
  const label = status === 'In queue' ? 'Processing' : status
  return <span className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-1 text-xs font-medium whitespace-nowrap ${ready ? 'border-[#234b42] bg-[#102d29] text-[#83f2c2]' : failed ? 'border-[#6d3048] bg-[#351526] text-[#ff9dbc]' : active ? 'border-[#4b386a] bg-[#281e3e] text-[#cfb8ff]' : 'border-edge bg-[#1b2540] text-[#accfff]'}`}><span className="size-1.5 rounded-full bg-current" />{t(label)}</span>
}

function SongRows({ songs }: { songs: Song[] }) {
  const studio = useStudio()
  const navigate = useNavigate()
  return <div className={`${panel} overflow-hidden`}>
    {songs.length === 0 && <p className="p-5 text-sm text-mute">No tracks match your selection.</p>}
    {songs.map(song => {
      const active = studio.song.id === song.id
      const liked = studio.favorites.includes(song.id)
      return <div key={song.id} className={`flex min-h-[57px] items-center gap-2 border-b border-edge/65 px-2 last:border-0 sm:gap-3 sm:px-3 ${active ? 'bg-[#102136]/75' : 'hover:bg-white/3'}`}>
        <button className="flex min-h-11 min-w-0 flex-1 items-center gap-2 text-left sm:gap-3" onClick={() => { if (song.videoId) { studio.select(song, false); navigate('/karaoke') } else if (active) studio.toggle(); else studio.select(song) }} aria-label={`${active && studio.playing ? 'Pause' : 'Play'} ${song.title}`}>
          <Art art={song.art} url={song.thumbnailUrl} className="size-9 shrink-0 rounded-md sm:size-10" />
          <span className="min-w-0"><span className={`block truncate text-sm font-semibold ${active ? 'text-laser' : ''}`}>{song.title}</span><span className="block truncate text-sm text-mute">{song.artist}</span></span>
        </button>
        <span className="hidden w-11 text-right font-display text-sm text-mute sm:block">{song.duration ? time(song.duration) : '—'}</span>
        <div className="hidden w-[94px] justify-center sm:flex"><Status status={song.status} /></div>
        <button className={`${iconButton} ${liked ? 'text-[#ff82bd]' : ''}`} aria-pressed={liked} aria-label={`Favorite ${song.title}`} onClick={() => studio.favorite(song.id)}><Heart size={17} fill={liked ? 'currentColor' : 'none'} /></button>
        <button className={`${iconButton} hidden sm:inline-flex ${active ? 'text-laser' : ''}`} aria-label={`Open ${song.title} in karaoke`} onClick={() => { if (!active) studio.select(song, false); navigate('/karaoke') }}>{active && studio.playing ? <AudioLines size={17} /> : <Play size={16} />}</button>
      </div>
    })}
  </div>
}

function ListCard({ list }: { list: Playlist }) {
  const { effects } = useStudio()
  const reduced = useReducedMotion()
  return <motion.div whileHover={effects && !reduced ? { y: -5, rotateX: 6, rotateY: -5, scale: 1.025 } : undefined} className="min-w-0 [transform-style:preserve-3d]" style={{ transformPerspective: 750 }}>
    <Link to={`/playlists/${list.id}`} className="group block overflow-hidden rounded-xl border border-edge bg-glass hover:border-laser/50">
      <div className="relative">
        <Art art={list.art} url={list.coverImage} className="aspect-[1.72] w-full" />
        <span className="absolute top-2 left-2 rounded border border-white/15 bg-[#080c1b]/90 px-1.5 py-1 text-xs font-semibold tracking-wide text-[#e2ecff]">{list.description}</span>
      </div>
      <div className="px-2.5 py-2.5"><p className="truncate text-sm font-semibold group-hover:text-laser">{list.title}</p><p className="mt-0.5 text-sm text-mute">{list.songs.length} tracks</p></div>
    </Link>
  </motion.div>
}

function ProcessingCard() {
  const { activeJob, songs, processing } = useStudio()
  const { t } = useLocale()
  const progress = activeJob?.progress ?? 0
  const normalizedStep = activeJob?.currentStep.toLowerCase()
  const stage = activeJob
    ? Math.max(0, stages.findIndex(label => label.toLowerCase() === normalizedStep))
    : -1
  return <div className={`${panel} overflow-hidden`}>
    <div className="border-b border-edge p-4">
      <div className="flex items-center justify-between gap-2"><span className="truncate text-sm font-semibold">{songs.find(s => s.id === activeJob?.songId)?.title ?? t('No active job')}</span><span className="rounded-full border border-[#49356c] bg-[#241938] px-2 py-1 text-xs font-semibold text-[#d9c8ff]">{t(activeJob?.status ?? 'IDLE')}</span></div>
      <Wave className="my-2 h-11! px-1" count={44} live={!!activeJob} />
      <div className="mb-2 flex items-center justify-between text-sm"><span className="text-mute">{t(activeJob?.currentStep ?? 'Waiting for an audio upload')}</span><strong className="font-display text-laser">{progress}%</strong></div>
      <progress aria-label="Processing progress" value={progress} max={100} className="block h-1.5 w-full overflow-hidden rounded bg-[#202741] [&::-moz-progress-bar]:bg-laser [&::-webkit-progress-bar]:bg-[#202741] [&::-webkit-progress-value]:bg-linear-to-r [&::-webkit-progress-value]:from-laser [&::-webkit-progress-value]:to-violetbeam" />
      {!processing && !activeJob && <p className="mt-2 text-xs text-mute">{t('No audio processing is running.')}</p>}
    </div>
    <ol className="space-y-2.5 px-4 py-3.5">
      {stages.map((label, i) => <li key={label} className={`flex items-center gap-2 text-sm ${i === stage && activeJob ? 'font-semibold text-laser' : 'text-mute'}`}>
        {activeJob && i < stage ? <CheckCircle2 size={15} className="shrink-0 text-[#75e9b9]" /> : i === stage && activeJob ? <Activity size={15} className="shrink-0" /> : <span className="mx-0.5 size-[11px] shrink-0 rounded-full border border-[#69789c]" />}
        <span>{t(label)}</span>
      </li>)}
    </ol>
  </div>
}

function Dashboard() {
  const { songs, lists, recent, query, effects } = useStudio()
  const { t } = useLocale()
  const recentSongs = recent.map(id => songs.find(s => s.id === id)!).filter(Boolean)
  return <>
    <section className="relative isolate flex min-h-[292px] items-center overflow-hidden rounded-2xl border border-[#273356] bg-[#080e1d] px-5 py-6 sm:px-9 xl:px-10">
      <div className="absolute inset-0 -z-20 bg-[radial-gradient(ellipse_at_74%_50%,#243569,transparent_54%)]" />
      <img src="/art/orb.webp" alt="" onError={e => { e.currentTarget.hidden = true }} className="absolute inset-0 -z-10 size-full object-cover object-[66%_50%] sm:object-contain sm:object-right" />
      <div className="absolute inset-0 -z-10 bg-linear-to-r from-[#080f20] via-[#080f20]/60 to-transparent sm:via-[#080f20]/16" />
      {effects && <div aria-hidden className="pointer-events-none absolute inset-0 -z-10">{Array.from({ length: 19 }, (_, i) => <i key={i} style={{ left: `${43 + (i * 17) % 55}%`, top: `${12 + (i * 23) % 77}%`, animationDelay: `${i * -.3}s` }} className="absolute size-0.5 animate-[drift_4s_ease-in-out_infinite] rounded-full bg-[#8bdfff] shadow-[0_0_7px_#00e5ff]" />)}</div>}
      <div>
        <div className="mb-3 inline-flex items-center gap-2 rounded-full border border-laser/30 bg-[#0d263b] px-3 py-1.5 text-xs font-semibold tracking-[.14em] text-laser"><span className="size-1.5 rounded-full bg-current shadow-[0_0_8px_currentColor]" /> {t('THE FUTURE OF KARAOKE')}</div>
        <h1 className="font-display text-[clamp(2.55rem,4.1vw,5rem)] leading-[.99] font-bold tracking-[-.055em]">AI Karaoke<br /><span className="bg-linear-to-r from-[#40efff] via-[#739dff] to-[#b68dff] bg-clip-text text-transparent">Studio 2050</span></h1>
        <p className="mt-3 max-w-[440px] text-sm leading-6 text-[#bac8e0] sm:text-base">{t('Your stage, reimagined. Transform tracks into immersive karaoke and sing beyond the ordinary.')}</p>
        <div className="mt-5 flex flex-wrap gap-2.5 text-sm"><Link to="/studio" className={`${primary} shadow-[0_0_23px_#00e5ff25]`}><Sparkles size={16} /> {t('Launch AI Studio')} <ArrowUpRight size={16} /></Link><Link to="/explore" className={`${secondary} bg-[#111930]/85`}><Search size={16} /> {t('Explore Music')}</Link></div>
      </div>
      <div aria-hidden className="absolute right-4 bottom-4 hidden rounded-md border border-[#396285] bg-[#0b182d]/90 px-2 py-1 font-display text-xs tracking-[.15em] text-[#9fd9ff] md:block">◈ SPATIAL AUDIO ENGINE</div>
    </section>
    <div className="mt-5 grid min-w-0 gap-5 min-[1150px]:grid-cols-[minmax(0,1fr)_300px] xl:grid-cols-[minmax(0,1fr)_320px] 2xl:grid-cols-[minmax(0,1fr)_355px]">
      <div className="min-w-0 space-y-4">
        <section><SectionTitle icon={History} title="Recent Songs" to="/library?view=recent" /><SongRows songs={withQuery(recentSongs, query).slice(0, 4)} /></section>
        <section><SectionTitle icon={ListMusic} title="Featured Playlists" to="/playlists" /><div className="grid grid-cols-2 gap-3 sm:grid-cols-4">{lists.filter(l => `${l.title} ${l.description}`.toLowerCase().includes(query.trim().toLowerCase())).slice(0, 4).map(list => <ListCard key={list.id} list={list} />)}</div>{query && !lists.some(l => `${l.title} ${l.description}`.toLowerCase().includes(query.trim().toLowerCase())) && <p className="text-sm text-mute">No playlists match your search.</p>}</section>
      </div>
      <div className="min-w-0 space-y-3.5">
        <section><SectionTitle icon={Sparkles} title="AI Processing" to="/studio" label="Open Studio" /><ProcessingCard /></section>
        <section className={`${panel} bg-[linear-gradient(125deg,#101b33,#191129)] px-3`}>
          <Link to="/karaoke" className="flex min-h-[68px] items-center gap-3 rounded-xl hover:text-laser"><span className="grid size-10 shrink-0 place-items-center rounded-lg border border-violetbeam/35 bg-violetbeam/15 text-violetbeam"><Mic2 size={19} /></span><span className="min-w-0 flex-1"><strong className="block font-display text-base">{t('Karaoke Mode')}</strong><span className="block text-sm text-mute">{t('Step into the soundstage')}</span></span><ArrowUpRight size={18} className="shrink-0 text-violetbeam" /></Link>
        </section>
        <section className="pt-1"><SectionTitle icon={CheckCircle2} title="Recently Processed" /><JobHistory compact /></section>
        <section className="pt-1"><SectionTitle icon={Heart} title="Favorite Collections" to="/library?view=favorites" label="Open" /><p className="text-sm text-mute">Revisit the tracks you’ve marked as favorites.</p></section>
      </div>
    </div>
  </>
}

function PageTitle({ tag, title, detail, children }: { tag: string; title: string; detail: string; children?: ReactNode }) {
  const { t } = useLocale()
  return <div className="mb-6 flex flex-wrap items-end justify-between gap-4 pt-4">
    <div><p className="mb-2 text-xs font-semibold tracking-[.21em] text-laser">{t(tag)}</p><h1 className="font-display text-4xl font-bold tracking-tight sm:text-5xl">{t(title)}</h1><p className="mt-2 text-sm leading-6 text-mute sm:text-base">{t(detail)}</p></div>{children}
  </div>
}

function Explorer() {
  const { songs, setSongs, refresh, enqueue, addToQueue, select, setError: setStudioError } = useStudio()
  const { t } = useLocale()
  const navigate = useNavigate()
  const [input, setInput] = useState('')
  const [searchQuery, setSearchQuery] = useState('')
  const [activeCategory, setActiveCategory] = useState('hot')
  const [searchResults, setSearchResults] = useState<ApiYouTubeSearchResult[]>([])
  const [searching, setSearching] = useState(false)
  const [startingVideoId, setStartingVideoId] = useState('')
  const [searchError, setSearchError] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [audioFile, setAudioFile] = useState<File | null>(null)
  const [processing, setProcessing] = useState(false)
  const [video, setVideo] = useState<{ id: string; title: string; artist: string }>()
  const [loading, setLoading] = useState(false)
  const [embed, setEmbed] = useState(false)
  const request = useRef<AbortController | null>(null)
  useEffect(() => {
    void performSearch('nhạc hot')
    return () => request.current?.abort()
  }, [])

  async function submit(e: FormEvent) {
    e.preventDefault()
    request.current?.abort()
    setError(''); setEmbed(false); setNotice(''); setVideo(undefined)
    const id = parseYoutube(input)
    if (!id) { setLoading(false); setError('Enter a valid YouTube video URL, not a channel or playlist URL.'); return }
    const controller = request.current = new AbortController()
    let timedOut = false
    const timer = window.setTimeout(() => { timedOut = true; controller.abort() }, 10000)
    setLoading(true)
    try {
      const info = await youtubeService.metadata(input, controller.signal)
      if (request.current === controller)
        setVideo({ id: info.videoId, title: info.title, artist: info.artist })
    } catch (reason) {
      if (request.current === controller && !controller.signal.aborted)
        setError(reason instanceof Error ? reason.message : 'YouTube metadata could not be loaded.')
      else if (request.current === controller && timedOut)
        setError('The YouTube metadata request timed out.')
    } finally {
      window.clearTimeout(timer)
      if (request.current === controller)
        setLoading(false)
    }
  }
  async function searchVideos(e: FormEvent) {
      e.preventDefault()
      const term = searchQuery.trim()
      if (!term) return
      setActiveCategory('')
      await performSearch(term)
  }
  async function performSearch(term: string) {
    const query = term.trim()
    if (!query) return
    request.current?.abort()
    const controller = request.current = new AbortController()
    setSearching(true)
    setSearchError('')
    setSearchResults([])
    try {
      const results = await youtubeService.search(query, controller.signal, 20)
      if (request.current === controller)
        setSearchResults(results)
    } catch (reason) {
      if (request.current === controller && !controller.signal.aborted)
        setSearchError(reason instanceof Error ? reason.message : 'YouTube search could not be completed.')
    } finally {
      if (request.current === controller)
        setSearching(false)
    }
  }
  function chooseCategory(category: { id: string; label: string; query: string }) {
    setActiveCategory(category.id)
    setSearchQuery(category.label)
    void performSearch(category.query)
  }
  function chooseVideo(result: ApiYouTubeSearchResult) {
      setVideo({ id: result.videoId, title: result.title, artist: result.artist })
      setEmbed(false)
      setError('')
      setNotice('')
  }
  async function queueSearchResult(result: ApiYouTubeSearchResult) {
    try {
      const saved = await songService.addYouTube(`https://www.youtube.com/watch?v=${result.videoId}`)
      if (await addToQueue(mapSong(saved)))
        setNotice(t('Added to your library and queue.'))
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'The YouTube video could not be added to the queue.')
    }
  }
  async function playSearchResult(result: ApiYouTubeSearchResult) {
    if (startingVideoId) return
    setStartingVideoId(result.videoId)
    try {
      const existing = songs.find(item => item.videoId === result.videoId)
      const target = existing ?? mapSong(await songService.addYouTube(`https://www.youtube.com/watch?v=${result.videoId}`))
      if (!existing)
        setSongs(items => items.some(item => item.id === target.id) ? items : [target, ...items])
      select(target, true)
      navigate('/karaoke')
    } catch (reason) {
      setStudioError(reason instanceof Error ? reason.message : 'The YouTube video could not be played.')
    } finally {
      setStartingVideoId('')
    }
  }
  async function add() {
    if (!video || songs.some(s => s.videoId === video.id)) return
    try {
      await songService.addYouTube(`https://www.youtube.com/watch?v=${video.id}`)
      await refresh()
      setNotice(t('YouTube link added to your library.'))
    } catch (reason) {
      setStudioError(reason instanceof Error ? reason.message : 'The YouTube link could not be saved.')
    }
  }
  async function createKaraoke(e: FormEvent) {
    e.preventDefault()
    if (!video || !audioFile || processing) return
    setProcessing(true)
    setError('')
    try {
      const linkedSong = await songService.upload(
        audioFile,
        video.title,
        video.artist,
        `https://www.youtube.com/watch?v=${video.id}`,
      )
      setAudioFile(null)
      await refresh()
      await enqueue(linkedSong.id)
      navigate('/studio')
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'The authorized audio could not be uploaded.')
    } finally {
      setProcessing(false)
    }
  }
  return <>
    <PageTitle tag="SOURCE EXPLORER" title="Explore YouTube" detail="Preview YouTube videos, then upload authorized audio to create synchronized karaoke tracks. Video audio is never downloaded." />
    <div className={`${panel} relative bg-[radial-gradient(ellipse_at_top_right,#251b47,transparent_70%)] p-4 sm:p-7`}>
      <form onSubmit={searchVideos} className="max-w-4xl">
        <label htmlFor="youtube-search" className="mb-2 flex items-center gap-2 text-sm font-medium"><Search size={18} className="text-laser" />{t('Search YouTube videos')}</label>
        <div className="flex flex-col gap-2 sm:flex-row"><input id="youtube-search" value={searchQuery} onChange={e => { setSearchQuery(e.target.value); setActiveCategory('') }} placeholder={t('Enter a song, artist, or search term')} className={`${field} min-h-13 flex-1`} /><button className={primary} type="submit" disabled={searching || !searchQuery.trim()}><Search size={17} />{searching ? t('Searching YouTube…') : t('Search videos')}</button></div>
      </form>
      <div className="mt-4">
        <p className="mb-2 text-xs font-semibold tracking-wide text-mute">{t('Browse karaoke by genre')}</p>
        <div className="flex gap-2 overflow-x-auto pb-1" role="group" aria-label={t('Karaoke categories')}>
          {youtubeCategories.map(category => <button key={category.id} type="button" aria-pressed={activeCategory === category.id} className={`min-h-9 shrink-0 rounded-full border px-3 text-xs font-medium transition ${activeCategory === category.id ? 'border-laser/40 bg-laser/10 text-laser' : 'border-edge bg-[#11172a] text-mute hover:border-laser/30 hover:text-white'}`} onClick={() => chooseCategory(category)}>{t(category.label)}</button>)}
        </div>
      </div>
      {searching && <p role="status" className="mt-4 text-sm text-mute">{t('Searching YouTube…')}</p>}
      {searchError && <p role="alert" className="mt-4 rounded-lg border border-[#6d3048] bg-[#351526] px-3 py-2 text-sm text-[#ffb3c8]">{searchError}</p>}
      <div className="mt-5 flex items-center justify-between gap-3"><h2 className="font-display text-lg font-bold">{t(searchQuery.trim() ? 'Search results' : 'Popular karaoke')}</h2><span className="text-xs text-mute">{searchResults.length} {t('tracks')}</span></div>
      {searchResults.length > 0 && <ul className="mt-3 grid gap-4 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
        {searchResults.map(result => <li key={result.videoId} className="flex min-w-0 flex-col overflow-hidden rounded-xl border border-edge bg-[#101526] transition hover:border-laser/40 hover:shadow-[0_8px_32px_#00e5ff12]">
          <button type="button" className="group relative aspect-video w-full overflow-hidden text-left" onClick={() => void playSearchResult(result)} disabled={!!startingVideoId} aria-label={`${t('Play video')}: ${result.title}`}>
            <Art url={result.thumbnailUrl} art={7} className="size-full transition-transform duration-300 group-hover:scale-105" /><span className="absolute inset-0 grid place-items-center bg-black/20 text-white transition group-hover:bg-black/35"><span className="grid size-12 place-items-center rounded-full border border-white/50 bg-black/35 backdrop-blur">{startingVideoId === result.videoId ? <Activity size={20} className="animate-pulse" /> : <Play size={20} fill="currentColor" />}</span></span>
          </button>
          <div className="flex min-h-[120px] flex-1 flex-col p-3">
            <button type="button" className="line-clamp-2 min-h-10 text-left text-sm font-semibold hover:text-laser" onClick={() => chooseVideo(result)}>{result.title}</button>
            <p className="mt-1 truncate text-xs text-mute">{result.artist}</p>
            <button type="button" className={`${secondary} mt-auto min-h-9 self-start px-2.5 text-xs`} onClick={() => void queueSearchResult(result)}><Plus size={14} />{t('Add to Queue')}</button>
          </div>
        </li>)}
      </ul>}
      {!searching && !searchError && searchResults.length === 0 && <p className="mt-4 text-sm text-mute">{t('No videos found. Try another search.')}</p>}
      <div className="my-5 border-t border-edge" />
      <form onSubmit={submit} className="max-w-4xl">
        <label htmlFor="youtube-url" className="mb-2 flex items-center gap-2 text-sm font-medium"><Youtube size={19} className="text-[#ff83ba]" /> {t('YouTube video URL')}</label>
        <div className="flex flex-col gap-2 sm:flex-row"><input id="youtube-url" value={input} onChange={e => setInput(e.target.value)} placeholder="https://www.youtube.com/watch?v=…" className={`${field} min-h-13 flex-1 border-laser/40`} aria-describedby={error ? 'url-error' : undefined} aria-invalid={!!error} /><button className={primary} type="submit"><Search size={17} /> {t('Preview video')}</button></div>
        {error && <p id="url-error" role="alert" className="mt-3 text-sm text-[#ff9dbc]">{error}</p>}
      </form>
      {loading && <div role="status" className="mt-5 text-sm text-mute"><Wave count={14} className="w-28" /> {t('Looking up video details…')}</div>}
    </div>
    {video && <div className={`${panel} mt-5 grid gap-5 p-4 md:grid-cols-[minmax(0,430px)_minmax(0,1fr)] sm:p-6`}>
      <div className="relative aspect-video overflow-hidden rounded-xl">{embed ? <Suspense fallback={<div role="status" className="grid size-full place-items-center text-sm text-mute">{t('Loading video preview…')}</div>}><YouTubeEmbed key={`${video.id}-explore`} videoId={video.id} title={video.title} autoplay onEnded={() => {}} /></Suspense> : <button onClick={() => setEmbed(true)} className="relative size-full" aria-label={`Play YouTube preview: ${video.title}`}><Art url={`https://i.ytimg.com/vi/${video.id}/hqdefault.jpg`} art={7} className="size-full" /><span className="absolute top-1/2 left-1/2 grid size-14 -translate-1/2 place-items-center rounded-full bg-laser text-space"><Play size={22} fill="currentColor" /></span></button>}</div>
      <div className="min-w-0 self-center"><Status status="Preview" /><h2 className="mt-3 font-display text-2xl font-bold break-words">{video.title}</h2><p className="mt-1 text-sm text-mute">{video.artist} · {t('Duration shown in the YouTube player')}</p><div className="mt-4 flex flex-wrap gap-2"><button className={primary} onClick={add} disabled={songs.some(s => s.videoId === video.id)}><Plus size={17} />{songs.some(s => s.videoId === video.id) ? t('In Library') : t('Add to Library')}</button><a className={secondary} href={`https://www.youtube.com/watch?v=${video.id}`} target="_blank" rel="noreferrer">{t('Open on YouTube')} <ArrowUpRight size={15} /></a></div>
        <form onSubmit={createKaraoke} className="mt-5 border-t border-edge pt-4">
          <p className="text-sm leading-6 text-mute">{t('To create karaoke, upload audio you own or are authorized to process. The YouTube video is used only for metadata and preview; the uploaded audio is what AI separates and transcribes.')}</p>
          <label className="mt-3 flex flex-col gap-1 text-sm text-mute">{t('Authorized audio file')}<input type="file" accept=".wav,.mp3,.flac,.m4a,.aac,.ogg,.webm,audio/*" onChange={e => setAudioFile(e.target.files?.[0] ?? null)} className={`${field} max-w-full`} /></label>
          <button className={`${primary} mt-3`} type="submit" disabled={!audioFile || processing}><Sparkles size={17} />{processing ? t('Uploading and queuing…') : t('Create karaoke from audio')}</button>
          {error && <p role="alert" className="mt-3 text-sm text-[#ff9dbc]">{error}</p>}
        </form>
        {notice && <p className="mt-3 text-sm text-laser" role="status">{notice}</p>}</div>
    </div>}
  </>
}

function JobHistory({ compact = false }: { compact?: boolean }) {
  const { jobs, songs } = useStudio()
  const entries = jobs.filter(j => j.status === 'Completed' || j.status === 'Failed' || j.status === 'Cancelled')
  return <div className={panel}>{(compact ? entries.slice(0, 2) : entries).map(job => {
    const song = songs.find(s => s.id === job.songId)
    if (!song) return null
    return <div key={job.id} className="flex items-center gap-3 border-b border-edge p-2.5 last:border-0"><Art className="size-8 shrink-0 rounded" art={song.art} /><p className="min-w-0 flex-1 truncate text-sm">{song.title}</p><span className="text-xs text-mute">{job.currentStep}</span><Status status={job.status === 'Completed' ? 'Ready' : job.status === 'Failed' ? 'Failed' : 'Uploaded'} /></div>
  })}</div>
}

function TranscriptEditor({ song }: { song: Song | undefined }) {
  const { song: currentSong, setLyrics, notify, pause } = useStudio()
  const { t } = useLocale()
  const [lines, setLines] = useState<Lyric[]>([])
  const [savedSnapshot, setSavedSnapshot] = useState('')
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [reviewingLine, setReviewingLine] = useState('')
  const reviewAudio = useRef<HTMLAudioElement | null>(null)
  const reviewRange = useRef<{ start: number; end: number } | null>(null)
  useEffect(() => {
    if (!song) {
      setLines([])
      setSavedSnapshot('')
      setLoading(false)
      return
    }
    const controller = new AbortController()
    setLines([])
    setSavedSnapshot('')
    setError('')
    setLoading(true)
    lyricsService.list(song.id, controller.signal).then(result => {
      const loaded = result.map(line => ({ ...line, words: line.words.map(word => ({ ...word })) }))
      setLines(loaded)
      setSavedSnapshot(JSON.stringify(loaded))
    }).catch(reason => {
      if (!controller.signal.aborted)
        setError(reason instanceof Error ? reason.message : 'Transcript could not be loaded.')
    }).finally(() => {
      if (!controller.signal.aborted)
        setLoading(false)
    })
    return () => controller.abort()
  }, [song?.id])

  useEffect(() => {
    setReviewingLine('')
    return () => {
      reviewRange.current = null
      reviewAudio.current?.pause()
      if (reviewAudio.current) {
        reviewAudio.current.removeAttribute('src')
        reviewAudio.current.load()
      }
      reviewAudio.current = null
    }
  }, [song?.id])

  function updateLine(index: number, text: string) {
    setLines(items => items.map((item, lineIndex) => lineIndex === index ? editLyricText(item, text) : item))
  }
  function updateWord(lineIndex: number, wordIndex: number, text: string) {
    setLines(items => items.map((item, index) => {
      if (index !== lineIndex) return item
      const words = item.words.map((word, wordPosition) => wordPosition === wordIndex ? { ...word, text } : word)
      const nextText = words.map(word => word.text).join(' ')
      const hasMultiWordEntry = words.some(word => lyricTokens(word.text).length !== 1)
      const edited = editLyricText(item, nextText)
      return {
        ...edited,
        words: hasMultiWordEntry || edited.needsAlignment ? [] : words,
        needsAlignment: edited.needsAlignment || hasMultiWordEntry,
      }
    }))
  }
  async function playReviewSegment(line: Lyric) {
    const track = song?.tracks.find(item => item.trackType === 'Vocal')
      ?? song?.tracks.find(item => item.trackType === 'Original')
    if (!song || !track) {
      setError('No vocal or original audio track is available for review.')
      return
    }
    if (reviewingLine === line.id && reviewAudio.current && !reviewAudio.current.paused) {
      reviewAudio.current.pause()
      reviewRange.current = null
      setReviewingLine('')
      return
    }
    pause()
    setError('')
    let player = reviewAudio.current
    if (!player) {
      player = new Audio()
      reviewAudio.current = player
      player.preload = 'auto'
      player.ontimeupdate = () => {
        const range = reviewRange.current
        if (range && player && player.currentTime >= range.end)
          player.currentTime = range.start
      }
    }
    reviewRange.current = { start: line.startTime, end: line.endTime }
    const src = apiUrl(track.streamUrl)
    try {
      if (player.src !== new URL(src, window.location.origin).href) {
        player.src = src
        await new Promise<void>((resolve, reject) => {
          player!.onloadedmetadata = () => resolve()
          player!.onerror = () => reject(new Error('The review audio could not be loaded.'))
        })
      }
      player.currentTime = line.startTime
      await player.play()
      setReviewingLine(line.id)
    } catch (reason) {
      setReviewingLine('')
      setError(reason instanceof Error ? reason.message : 'The review segment could not be played.')
    }
  }
  async function save() {
    if (!song || saving || JSON.stringify(lines) === savedSnapshot) return
    setSaving(true)
    setError('')
    const original = JSON.parse(savedSnapshot) as Lyric[]
    const originalById = new Map(original.map(line => [line.id, line]))
    const next = [...lines]
    const checkpoint = [...original]
    let savedCount = 0
    try {
      for (let index = 0; index < lines.length; index++) {
        const line = lines[index]
        const previous = originalById.get(line.id)
        if (!previous || line.text === previous.text) continue
        const result = await lyricsService.updateText(song.id, line.id, line.text)
        next[index] = { ...result.lyric, words: result.lyric.words.map(word => ({ ...word })) }
        checkpoint[index] = next[index]
        savedCount++
        setLines([...next])
        if (currentSong.id === song.id) setLyrics([...next])
      }
      setLines(next)
      setSavedSnapshot(JSON.stringify(next))
      if (currentSong.id === song.id) setLyrics(next)
      notify(`${savedCount} transcript correction${savedCount === 1 ? '' : 's'} saved. Segment timestamps were preserved.`)
    } catch (reason) {
      setLines(next)
      setSavedSnapshot(JSON.stringify(checkpoint))
      if (currentSong.id === song.id) setLyrics(next)
      const detail = reason instanceof Error ? reason.message : 'Transcript corrections could not be saved.'
      setError(savedCount > 0 ? `${savedCount} line(s) saved, but the remaining changes failed: ${detail}` : detail)
    } finally {
      setSaving(false)
    }
  }
  const dirty = JSON.stringify(lines) !== savedSnapshot
  return <>
  <section className={`${panel} mt-6 overflow-hidden`} aria-labelledby="transcript-editor-title">
    <div className="flex flex-wrap items-center justify-between gap-3 border-b border-edge px-4 py-4 sm:px-5">
      <div>      <p className="text-xs font-semibold tracking-[.16em] text-laser">{t('MANUAL REVIEW')}</p><h2 id="transcript-editor-title" className="mt-1 font-display text-xl font-bold">{t('Transcript Review')}</h2><p className="mt-1 text-sm text-mute">{t('Edit recognized text manually or use Preview to replay and re-recognize one selected segment.')}</p></div>
      <div className="flex flex-wrap gap-2"><Link className={secondary} to="/preview"><AudioLines size={16} />{t('Open Preview')}</Link><button className={primary} disabled={!dirty || loading || saving || lines.length === 0} onClick={() => void save()}><Check size={17} />{saving ? t('Saving…') : t('Save corrections')}</button></div>
    </div>
    <div className="p-4 sm:p-5">
      {!song ? <p className="text-sm text-mute">{t('Choose an uploaded song with a processed track to review its transcript.')}</p> : <p className="mb-3 text-sm text-mute">{t('Editing')}: <strong className="text-white">{song.title}</strong> · {song.artist}</p>}
      {loading ? <p role="status" className="py-5 text-sm text-mute">{t('Loading transcript…')}</p> : error ? <p role="alert" className="mb-3 rounded-lg border border-[#6d3048] bg-[#351526] px-3 py-2 text-sm text-[#ffb3c8]">{error}</p> : lines.length === 0 ? <p className="rounded-xl border border-edge bg-[#101526] px-4 py-5 text-sm text-mute">{song ? t('No transcript lines are available yet. Process the uploaded audio first.') : t('Transcript editing is available after you select a song.')}</p> : <div className="max-h-[560px] space-y-3 overflow-y-auto">
        {lines.map((line, lineIndex) => <article key={line.id} className={`rounded-xl border bg-[#101526] p-3 sm:p-4 ${line.needsReview || line.needsAlignment ? 'border-[#8a6630]' : 'border-edge'}`}>
          <div className="mb-2 flex flex-wrap items-center justify-between gap-3">
            <span className={`text-xs font-semibold tracking-wide ${line.needsReview || line.needsAlignment ? 'text-[#ffd27c]' : 'text-violetbeam'}`}>{t('LINE')} {lineIndex + 1}{line.needsReview ? ` · ${t('REVIEW')}` : ''}{line.needsAlignment ? ` · ${t('ALIGNMENT NEEDED')}` : ''}</span>
            <div className="flex items-center gap-2"><button className={`${secondary} min-h-9 px-2.5 text-xs`} onClick={() => void playReviewSegment(line)}>{reviewingLine === line.id ? <Pause size={14} /> : <Play size={14} />}{reviewingLine === line.id ? t('Stop preview') : t('Listen / loop')}</button><span className="font-display text-xs tabular-nums text-mute">{time(line.startTime)} – {time(line.endTime)}</span></div>
          </div>
          <p className="mb-2 text-xs text-mute">{t('Recognized')}: <span className="text-[#c7d2e9]">{line.originalText || line.text}</span></p>
          {line.confidenceScore !== null && <p className="mb-2 text-xs text-mute">Model confidence estimate: {Math.round(line.confidenceScore * 100)}% · uncalibrated, verify by listening</p>}
          {line.correctionReason && <p className="mb-2 text-xs text-[#ffd27c]">{line.correctionReason}</p>}
          <label className="mb-3 block text-xs text-mute">{t('Review / corrected text')}<textarea aria-label={`${t('Review line')} ${lineIndex + 1}`} className={`${field} mt-1 min-h-16 w-full py-2`} value={line.text} maxLength={2000} onChange={event => updateLine(lineIndex, event.target.value)} /></label>
          {line.words.length > 0 && <div className="flex flex-wrap gap-2">
            {line.words.map((word, wordIndex) => <label key={`${line.id}-${wordIndex}`} className="flex min-w-[120px] flex-1 flex-col gap-1 text-xs text-mute">
              <span className="tabular-nums">{time(word.startTime)}–{time(word.endTime)}</span><input aria-label={`Line ${lineIndex + 1}, word ${wordIndex + 1}`} className={`${field} min-h-10`} value={word.text} maxLength={200} onChange={event => updateWord(lineIndex, wordIndex, event.target.value)} />
            </label>)}
          </div>}
        </article>)}
      </div>}
      {lines.length > 0 && <p className="mt-3 text-xs leading-5 text-mute">{t('Listening loops the vocal segment. Single-word edits preserve matching word timestamps; multi-word or count-changing edits are flagged for alignment. The current worker has no validated Vietnamese forced-alignment model, so Karaoke playback is paused for lyrics that need alignment.')}</p>}
      {!error && <p role="status" aria-live="polite" className="mt-3 min-h-5 text-sm text-[#82f2c3]">{!dirty && savedSnapshot ? 'All transcript changes are saved.' : ''}</p>}
    </div>
  </section>
  </>
}

function Preview() {
  const {
    song,
    lyrics,
    setLyrics,
    position,
    seek,
    playing,
    pause,
    toggle,
    notify,
  } = useStudio()
  const { t } = useLocale()
  const [selectedId, setSelectedId] = useState('')
  const [draft, setDraft] = useState('')
  const [startDraft, setStartDraft] = useState('')
  const [endDraft, setEndDraft] = useState('')
  const [recognizedText, setRecognizedText] = useState('')
  const [recognitionModel, setRecognitionModel] = useState('')
  const [recognizing, setRecognizing] = useState(false)
  const [saving, setSaving] = useState(false)
  const [structureSaving, setStructureSaving] = useState(false)
  const [addingLine, setAddingLine] = useState(false)
  const [newLineText, setNewLineText] = useState('')
  const [newLineStart, setNewLineStart] = useState('')
  const [newLineEnd, setNewLineEnd] = useState('')
  const [deletedLine, setDeletedLine] = useState<{ line: Lyric; index: number } | null>(null)
  const [error, setError] = useState('')
  const lines = lyrics
  const { line: activeIndex } = lyricAt(position, lines)
  const activeLine = lines[activeIndex]
  const selectedLine = lines.find(item => item.id === selectedId)
  const previousLine = lines[activeIndex - 1]
  const nextLine = lines[activeIndex + 1]
  const hasAudio = song.tracks.some(track => track.trackType === 'Vocal' || track.trackType === 'Original')
  const segmentRecognizable = !!selectedLine && selectedLine.endTime - selectedLine.startTime <= 30

  useEffect(() => {
    setSelectedId('')
    setDraft('')
    setStartDraft('')
    setEndDraft('')
    setRecognizedText('')
    setRecognitionModel('')
    setAddingLine(false)
    setNewLineText('')
    setNewLineStart('')
    setNewLineEnd('')
    setDeletedLine(null)
    setError('')
  }, [song.id])

  useEffect(() => {
    if (selectedId && lines.some(item => item.id === selectedId)) return
    const line = lines[lyricAt(position, lines).line]
    setSelectedId(line?.id ?? '')
    setDraft(line?.text ?? '')
    setStartDraft(line ? String(line.startTime) : '')
    setEndDraft(line ? String(line.endTime) : '')
  }, [selectedId, lines, position])

  function chooseLine(line: Lyric) {
    if (playing) pause()
    setSelectedId(line.id)
    setDraft(line.text)
    setStartDraft(String(line.startTime))
    setEndDraft(String(line.endTime))
    setRecognizedText('')
    setRecognitionModel('')
    setError('')
    seek(line.startTime)
  }

  async function recognizeSelected() {
    if (!song.id || !selectedLine || recognizing || !hasAudio) return
    setRecognizing(true)
    setError('')
    setRecognizedText('')
    setRecognitionModel('')
    try {
      const result = await lyricsService.recognizeSegment(song.id, selectedLine.id)
      setRecognizedText(result.recognizedText)
      setRecognitionModel(result.model)
      if (!result.recognizedText)
        setError('No speech was recognized in this segment. Listen again or keep editing manually.')
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'The selected audio segment could not be recognized.')
    } finally {
      setRecognizing(false)
    }
  }

  async function saveLine() {
    if (!song.id || !selectedLine || saving) return
    const startTime = Number(startDraft)
    const endTime = Number(endDraft)
    if (!draft.trim() || !Number.isFinite(startTime) || !Number.isFinite(endTime) || startTime < 0 || endTime <= startTime) {
      setError('Enter non-empty lyrics and a valid start/end time range.')
      return
    }
    if (draft.trim() === selectedLine.text && startTime === selectedLine.startTime && endTime === selectedLine.endTime) return
    setSaving(true)
    setError('')
    try {
      const result = await lyricsService.updateSegment(song.id, selectedLine.id, { text: draft, startTime, endTime })
      setLyrics(current => current.map(item => item.id === result.lyric.id ? result.lyric : item))
      setDraft(result.lyric.text)
      setStartDraft(String(result.lyric.startTime))
      setEndDraft(String(result.lyric.endTime))
      notify(result.version.isVerified
        ? 'Lyrics saved as a verified version.'
        : startTime !== selectedLine.startTime || endTime !== selectedLine.endTime
          ? 'Lyrics and segment timing saved.'
          : 'Preview correction saved. Existing segment timestamps were preserved.')
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'The preview correction could not be saved.')
    } finally {
      setSaving(false)
    }
  }

  function beginAddLine() {
    setAddingLine(true)
    setNewLineText('')
    setNewLineStart(String(Number(position.toFixed(3))))
    setNewLineEnd('')
    setError('')
  }

  async function addLine(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!song.id || structureSaving) return
    const text = newLineText.normalize('NFC').trim()
    const startTime = Number(newLineStart)
    const endTime = Number(newLineEnd)
    if (!text || !Number.isFinite(startTime) || !Number.isFinite(endTime) ||
      startTime < 0 || endTime <= startTime || song.duration > 0 && endTime > song.duration + 1) {
      setError(t('Enter lyrics and valid audio timestamps.'))
      return
    }

    setStructureSaving(true)
    setError('')
    try {
      const line = await lyricsService.addLine(song.id, {
        text,
        originalText: text,
        correctedText: text,
        startTime,
        endTime,
        sequence: lines.length,
        words: [],
        confidenceScore: null,
        alternativeSuggestions: [],
        needsReview: false,
        correctionReason: null,
        needsAlignment: false,
      })
      setLyrics(current => [...current, line])
      setDeletedLine(null)
      setAddingLine(false)
      setNewLineText('')
      setNewLineEnd('')
      chooseLine(line)
      notify(t('Transcript line added.'))
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : t('Transcript line could not be added.'))
    } finally {
      setStructureSaving(false)
    }
  }

  async function deleteLine(line: Lyric, index: number) {
    if (!song.id || structureSaving || !window.confirm(t('Delete this transcript line?'))) return
    setStructureSaving(true)
    setError('')
    try {
      await lyricsService.deleteLine(song.id, line.id)
      setLyrics(current => current.filter(item => item.id !== line.id))
      setDeletedLine({ line, index })
      notify(t('Transcript line deleted.'))
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : t('Transcript line could not be deleted.'))
    } finally {
      setStructureSaving(false)
    }
  }

  async function undoDelete() {
    if (!song.id || !deletedLine || structureSaving) return
    setStructureSaving(true)
    setError('')
    let restored: Lyric | undefined
    try {
      const { line, index } = deletedLine
      restored = await lyricsService.addLine(song.id, {
        text: line.text,
        originalText: line.originalText,
        correctedText: line.correctedText,
        confidenceScore: line.confidenceScore,
        alternativeSuggestions: line.alternativeSuggestions,
        needsReview: line.needsReview,
        correctionReason: line.correctionReason,
        needsAlignment: line.needsAlignment,
        startTime: line.startTime,
        endTime: line.endTime,
        sequence: index,
        words: line.words,
      })
      const next = [...lines]
      next.splice(Math.min(deletedLine.index, next.length), 0, restored)
      await lyricsService.reorderLines(song.id, next.map(item => item.id))
      setLyrics(next.map((item, sequence) => ({ ...item, sequence })))
      setDeletedLine(null)
      chooseLine(restored)
      notify(t('Transcript line restored.'))
    } catch (reason) {
      if (restored) {
        const created = restored
        setLyrics(current => [...current, created])
        setDeletedLine(null)
      }
      setError(reason instanceof Error ? reason.message : t('Transcript line could not be restored.'))
    } finally {
      setStructureSaving(false)
    }
  }

  async function moveLine(index: number, offset: -1 | 1) {
    const target = index + offset
    if (!song.id || structureSaving || target < 0 || target >= lines.length) return
    const reordered = [...lines]
    ;[reordered[index], reordered[target]] = [reordered[target], reordered[index]]
    setStructureSaving(true)
    setError('')
    try {
      await lyricsService.reorderLines(song.id, reordered.map(item => item.id))
      setLyrics(reordered.map((item, sequence) => ({ ...item, sequence })))
      notify(t('Transcript order saved.'))
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : t('Transcript order could not be saved.'))
    } finally {
      setStructureSaving(false)
    }
  }

  function renderStageLine(line: Lyric | undefined, state: 'previous' | 'active' | 'next') {
    if (!line) return <p className="min-h-8" />
    const style = state === 'active'
      ? 'my-5 font-display text-[clamp(1.9rem,4.2vw,5rem)] leading-tight font-bold text-laser [text-shadow:0_0_24px_#00e5ff70]'
      : state === 'previous'
        ? 'font-display text-lg text-[#a0aac5] sm:text-2xl'
        : 'font-display text-xl text-[#dce6ff] sm:text-3xl'
    return <button
      type="button"
      onClick={() => chooseLine(line)}
      className={`w-full rounded-lg px-2 py-1 text-center transition hover:bg-white/5 focus-visible:outline-2 focus-visible:outline-laser ${style}`}
      aria-label={`Select line ${line.sequence + 1}: ${line.text}`}
    >
      {state === 'active' && line.words.length > 0
        ? line.words.map((word, index) => <span key={`${line.id}-${index}`} className={position >= word.startTime && position < word.endTime ? 'text-[#9bf8ff] underline decoration-laser decoration-2 underline-offset-8' : ''}>{index > 0 ? ' ' : ''}{word.text}</span>)
        : state === 'active'
          ? line.text
          : line.text}
    </button>
  }

  return <>
    <PageTitle tag="MANUAL LYRICS REVIEW" title="Preview" detail="Play synchronized lyrics, pause when a line looks wrong, then re-recognize only that audio segment or edit it yourself.">
      <Link className={secondary} to="/karaoke"><Mic2 size={16} />Karaoke Player</Link>
    </PageTitle>
    {!song.id ? <section className={`${panel} p-6 text-center`}>
      <p className="font-display text-xl font-bold">Choose a song to preview</p>
      <Link className={`${primary} mt-4`} to="/library"><Music2 size={16} />Open library</Link>
    </section> : <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1fr)_minmax(320px,390px)]">
      <section className={`${panel} relative isolate flex min-h-[560px] flex-col overflow-hidden bg-[#0a1024] p-4 sm:p-6`}>
        <div aria-hidden className="pointer-events-none absolute inset-0 -z-10 bg-[radial-gradient(ellipse_at_50%_30%,#24366a80,transparent_68%),radial-gradient(ellipse_at_bottom_right,#4d1c6470,transparent_65%)]" />
        <div className="flex flex-wrap items-center justify-between gap-3">
          <span className="flex items-center gap-2 text-xs font-semibold tracking-[.18em] text-laser"><span className={`size-2 rounded-full ${playing ? 'animate-pulse bg-[#82f2c3]' : 'bg-[#ffd27c]'}`} />{t(playing ? 'PLAYING PREVIEW' : 'PREVIEW PAUSED')}</span>
          <span className="text-xs text-mute">{lines.length} lyric segments</span>
        </div>
        <div className="mt-5 flex min-w-0 items-center gap-3">
          <Art art={song.art} url={song.thumbnailUrl} className="size-14 shrink-0 rounded-xl border border-violetbeam/35 sm:size-16" />
          <div className="min-w-0"><h2 className="truncate font-display text-xl font-bold">{song.title}</h2><p className="truncate text-sm text-mute">{song.artist}</p></div>
        </div>
        <div className="relative my-auto min-w-0 px-1 py-8 text-center sm:px-4">
          <Wave count={59} signal className="pointer-events-none absolute inset-x-0 top-1/2 -z-10 h-40! opacity-20" live={playing} />
          {lines.length === 0 ? <p className="my-12 font-display text-lg text-[#a0aac5] sm:text-2xl">{t('No timestamped lyrics are available yet.')}</p> : <>
            {renderStageLine(previousLine, 'previous')}
            {renderStageLine(activeLine, 'active')}
            {renderStageLine(nextLine, 'next')}
          </>}
        </div>
        {selectedLine?.needsAlignment && <p className="mb-3 rounded-lg border border-[#8a6630] bg-[#302713] px-3 py-2 text-xs text-[#ffd27c]">{t('This segment still needs word-level alignment. Its saved line timestamps are preserved; Preview shows the segment without inventing word timings.')}</p>}
        <div className="mt-auto space-y-2">
          <Timeline />
          <Transport />
        </div>
      </section>

      <aside className="space-y-5">
        <section className={`${panel} overflow-hidden`}>
          <div className="border-b border-edge px-4 py-3"><h2 className="font-display text-lg font-bold">{t('Edit selected line')}</h2><p className="mt-1 text-xs text-mute">{t('Click a lyric line to pause and select its real audio interval.')}</p></div>
          <div className="space-y-3 p-4">
            {error && <p role="alert" className="rounded-lg border border-[#6d3048] bg-[#351526] px-3 py-2 text-sm text-[#ffb3c8]">{error}</p>}
            {selectedLine ? <>
              <p className="flex items-center justify-between gap-2 text-xs text-mute"><span>{t('Line')} {selectedLine.sequence + 1}</span><span className="font-display tabular-nums">{time(selectedLine.startTime)} – {time(selectedLine.endTime)}</span></p>
              <label className="block text-sm font-semibold text-[#d4def4]">{t('Lyrics')}<textarea aria-label={t('Selected lyric text')} className={`${field} mt-2 min-h-28 w-full resize-y py-3`} value={draft} maxLength={2000} onChange={event => setDraft(event.target.value)} /></label>
              <div className="grid grid-cols-2 gap-2">
                <label className="block text-xs text-mute">{t('Start time (seconds)')}<input aria-label={t('Start time (seconds)')} className={`${field} mt-1 min-h-10 w-full`} type="number" min="0" step="0.01" value={startDraft} onChange={event => setStartDraft(event.target.value)} /></label>
                <label className="block text-xs text-mute">{t('End time (seconds)')}<input aria-label={t('End time (seconds)')} className={`${field} mt-1 min-h-10 w-full`} type="number" min="0" step="0.01" value={endDraft} onChange={event => setEndDraft(event.target.value)} /></label>
              </div>
              <div className="flex flex-wrap gap-2">
                <button className={secondary} disabled={!hasAudio || !segmentRecognizable || recognizing} onClick={() => void recognizeSelected()}><Sparkles size={16} />{recognizing ? t('Recognizing segment…') : t('Recognize this segment')}</button>
                <button className={primary} disabled={saving || (!draft.trim() || draft.trim() === selectedLine.text && Number(startDraft) === selectedLine.startTime && Number(endDraft) === selectedLine.endTime)} onClick={() => void saveLine()}><Check size={16} />{saving ? t('Saving…') : t('Save line')}</button>
              </div>
              {!hasAudio && <p className="text-xs text-mute">An uploaded Original or Vocal track is required for audio recognition.</p>}
              {!segmentRecognizable && <p className="text-xs text-mute">Audio recognition is limited to segments of 30 seconds or less.</p>}
              {recognizedText && <div className="rounded-lg border border-[#286349] bg-[#12362d]/70 p-3">
                <p className="text-[11px] font-semibold uppercase tracking-wide text-[#82f2c3]">Audio recognition · {recognitionModel}</p>
                <p className="mt-2 whitespace-pre-wrap text-sm">{recognizedText}</p>
                <button className={`${secondary} mt-3 min-h-9 px-2.5 text-xs`} onClick={() => setDraft(recognizedText)}><Check size={14} />{t('Use this text')}</button>
              </div>}
            </> : <p className="text-sm text-mute">Select a timestamped lyric line to edit or recognize its audio.</p>}
          </div>
        </section>
        <section className={`${panel} overflow-hidden`}>
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-edge px-4 py-3"><div><h2 className="font-display text-lg font-bold">{t('Transcript')}</h2><span className="text-xs text-mute">{lines.length} {t('lines')}</span></div><button type="button" className={`${secondary} min-h-9 px-3 text-xs`} disabled={structureSaving} onClick={beginAddLine}><Plus size={15} />{t('Add transcript line')}</button></div>
          {addingLine && <form className="space-y-3 border-b border-edge p-4" onSubmit={event => void addLine(event)}>
            <label className="block text-sm font-semibold text-[#d4def4]">{t('Lyrics')}<textarea autoFocus className={`${field} mt-2 min-h-20 w-full resize-y py-3`} maxLength={2000} value={newLineText} onChange={event => setNewLineText(event.target.value)} /></label>
            <div className="grid grid-cols-2 gap-2">
              <label className="block text-xs text-mute">{t('Start time (seconds)')}<input className={`${field} mt-1 min-h-10 w-full`} type="number" min="0" step="0.001" value={newLineStart} onChange={event => setNewLineStart(event.target.value)} /></label>
              <label className="block text-xs text-mute">{t('End time (seconds)')}<input className={`${field} mt-1 min-h-10 w-full`} type="number" min="0" step="0.001" value={newLineEnd} onChange={event => setNewLineEnd(event.target.value)} /></label>
            </div>
            <div className="flex gap-2"><button className={primary} type="submit" disabled={structureSaving}><Check size={15} />{structureSaving ? t('Saving…') : t('Add line')}</button><button className={secondary} type="button" disabled={structureSaving} onClick={() => setAddingLine(false)}>{t('Cancel')}</button></div>
          </form>}
          {deletedLine && <div role="status" className="flex flex-wrap items-center justify-between gap-2 border-b border-edge bg-[#101526] px-4 py-2 text-sm text-mute"><span>{t('Transcript line deleted.')}</span><button type="button" className={`${secondary} min-h-9 px-3 text-xs`} disabled={structureSaving} onClick={() => void undoDelete()}><ArrowDownUp size={14} />{t('Undo delete')}</button></div>}
          <ol className="max-h-[430px] divide-y divide-edge/70 overflow-y-auto">
            {lines.map((line, index) => <li key={line.id}>
              <div className="flex items-stretch">
                <button type="button" onClick={() => chooseLine(line)} aria-current={selectedId === line.id ? 'true' : undefined} className={`flex min-h-14 min-w-0 flex-1 items-start gap-3 px-4 py-3 text-left transition hover:bg-white/5 ${selectedId === line.id ? 'bg-laser/10' : ''}`}>
                  <span className="w-10 shrink-0 pt-0.5 font-display text-xs tabular-nums text-mute">{time(line.startTime)}</span>
                  <span className={`min-w-0 flex-1 text-sm leading-5 ${selectedId === line.id ? 'text-laser' : 'text-[#d4def4]'}`}>{line.text}</span>
                  {line.needsReview && <span className="rounded bg-[#302713] px-1.5 py-0.5 text-[10px] font-semibold text-[#ffd27c]">REVIEW</span>}
                </button>
                <div className="flex shrink-0 flex-col justify-center border-l border-edge/70 px-1">
                  <button type="button" aria-label={t('Move line up')} className="grid size-8 place-items-center rounded text-mute hover:bg-white/5 hover:text-laser disabled:opacity-30" disabled={structureSaving || index === 0} onClick={() => void moveLine(index, -1)}><ArrowUp size={14} /></button>
                  <button type="button" aria-label={t('Move line down')} className="grid size-8 place-items-center rounded text-mute hover:bg-white/5 hover:text-laser disabled:opacity-30" disabled={structureSaving || index === lines.length - 1} onClick={() => void moveLine(index, 1)}><ArrowDown size={14} /></button>
                  <button type="button" aria-label={t('Delete line')} className="grid size-8 place-items-center rounded text-mute hover:bg-[#351526] hover:text-[#ffb3c8] disabled:opacity-30" disabled={structureSaving} onClick={() => void deleteLine(line, index)}><Trash2 size={14} /></button>
                </div>
              </div>
            </li>)}
          </ol>
        </section>
      </aside>
    </div>}
  </>
}

function previewCorrections(lines: Lyric[], session: ApiLyricsCorrectionSession | null, drafts: Record<string, string>) {
  const tokens = lines.flatMap(line => lyricTokens(line.text))
  const accepted = session?.suggestions
    .filter(item => item.status === 'Accepted')
    .sort((left, right) => right.startToken - left.startToken) ?? []
  for (const item of accepted) {
    if (item.startToken < 0 || item.startToken + item.originalTokenCount > tokens.length) continue
    tokens.splice(item.startToken, item.originalTokenCount, ...lyricTokens(drafts[item.id] ?? item.suggestedText))
  }
  return tokens.join(' ')
}

function differenceTime(item: ApiLyricsCorrectionItem, lines: Lyric[]) {
  let token = 0
  for (const line of lines) {
    const count = lyricTokens(line.text).length
    if (item.startToken < token + count || item.startToken === token + count && item.originalTokenCount === 0)
      return `${time(line.startTime)}–${time(line.endTime)}`
    token += count
  }
  return 'No existing timestamp'
}

function ReferenceLyricsEditor({
  song,
  lines,
  onApplied,
}: {
  song: Song | undefined
  lines: Lyric[]
  onApplied: (lyrics: ApiLyric[]) => void
}) {
  const { t } = useLocale()
  const [referenceText, setReferenceText] = useState('')
  const [session, setSession] = useState<ApiLyricsCorrectionSession | null>(null)
  const [versions, setVersions] = useState<ApiLyricsVersion[]>([])
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const [loading, setLoading] = useState(false)
  const [working, setWorking] = useState(false)
  const [restoringVersion, setRestoringVersion] = useState('')
  const [error, setError] = useState('')
  const [aiError, setAiError] = useState('')
  const [notice, setNotice] = useState('')

  useEffect(() => {
    if (!song) {
      setReferenceText('')
      setSession(null)
      setVersions([])
      setDrafts({})
      setLoading(false)
      return
    }
    const controller = new AbortController()
    setReferenceText('')
    setSession(null)
    setVersions([])
    setDrafts({})
    setError('')
    setAiError('')
    setNotice('')
    setLoading(true)
    Promise.all([
      lyricsService.reference(song.id, controller.signal),
      lyricsService.versions(song.id, controller.signal),
    ]).then(([reference, savedVersions]) => {
      setReferenceText(reference?.content ?? '')
      setVersions(savedVersions)
    }).catch(reason => {
      if (!controller.signal.aborted)
        setError(reason instanceof Error ? reason.message : 'Reference lyrics could not be loaded.')
    }).finally(() => {
      if (!controller.signal.aborted)
        setLoading(false)
    })
    return () => controller.abort()
  }, [song?.id])

  function useSession(next: ApiLyricsCorrectionSession) {
    setSession(next)
    setDrafts(Object.fromEntries(next.suggestions.map(item => [item.id, item.suggestedText])))
  }

  async function pasteReference() {
    setError('')
    try {
      setReferenceText(await navigator.clipboard.readText())
      setSession(null)
      setNotice(t('Reference text pasted. Review it before comparing.'))
    } catch (reason) {
      setError(reason instanceof Error ? `Clipboard access failed: ${reason.message}` : 'Clipboard access was denied.')
    }
  }

  async function compareAndAnalyze() {
    if (!song || !referenceText.trim() || working) return
    setWorking(true)
    setError('')
    setAiError('')
    setNotice('')
    try {
      const reference = await lyricsService.saveReference(song.id, referenceText)
      const compared = await lyricsService.compare(song.id, reference.id)
      useSession(compared)
      if (compared.suggestions.length === 0) {
        setNotice(t('The normalized lyrics match. No correction was applied.'))
        return
      }
      try {
        const analyzed = await lyricsService.analyze(song.id, compared.id)
        useSession(analyzed)
        setNotice(t('Analysis is ready. Review every suggestion before applying.'))
      } catch (reason) {
        setAiError(reason instanceof Error
          ? `Text comparison was saved, but local AI analysis failed: ${reason.message}`
          : 'Text comparison was saved, but local AI analysis failed.')
        setNotice(t('Reference-based differences are available for manual review; nothing was applied.'))
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Reference lyrics could not be compared.')
    } finally {
      setWorking(false)
    }
  }

  async function updateDecision(item: ApiLyricsCorrectionItem, status: 'Accepted' | 'Rejected') {
    if (!song || !session || working) return
    setWorking(true)
    setError('')
    try {
      const next = await lyricsService.decisions(song.id, session.id, [{
        itemId: item.id,
        status,
        suggestedText: drafts[item.id] ?? item.suggestedText,
      }])
      useSession(next)
      setNotice(t(status === 'Accepted' ? 'Suggestion accepted for preview.' : 'Suggestion rejected; original wording retained.'))
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'The correction decision could not be saved.')
    } finally {
      setWorking(false)
    }
  }

  async function decideAll(status: 'Accepted' | 'Rejected') {
    if (!song || !session || session.suggestions.length === 0 || working) return
    setWorking(true)
    setError('')
    try {
      const decisions = session.suggestions.map(item => ({
        itemId: item.id,
        status,
        suggestedText: status === 'Rejected' ? item.originalText : drafts[item.id] ?? item.suggestedText,
      }))
      const next = await lyricsService.decisions(song.id, session.id, decisions)
      useSession(next)
      setNotice(t(status === 'Accepted' ? 'All suggestions accepted for preview.' : 'All suggestions rejected; original wording retained.'))
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Correction decisions could not be saved.')
    } finally {
      setWorking(false)
    }
  }

  async function applyCorrections() {
    if (!song || !session || working) return
    setWorking(true)
    setError('')
    try {
      const result = await lyricsService.apply(song.id, session.id)
      onApplied(result.lyrics)
      setSession({ ...session, status: 'Applied' })
      setNotice(result.version.isVerified
        ? t('Verified lyric version saved. Existing line times were preserved; any alignment warnings remain visible.')
        : t('Lyrics saved.'))
      try {
        setVersions(await lyricsService.versions(song.id))
      } catch (reason) {
        setError(reason instanceof Error
          ? `Lyrics were applied, but version history could not be refreshed: ${reason.message}`
          : 'Lyrics were applied, but version history could not be refreshed.')
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Reviewed corrections could not be applied.')
    } finally {
      setWorking(false)
    }
  }

  async function restoreVersion(version: ApiLyricsVersion) {
    if (!song || working || !window.confirm(`Restore version ${version.versionNumber} (${version.versionType})?`)) return
    setWorking(true)
    setRestoringVersion(version.id)
    setError('')
    try {
      const result = await lyricsService.restore(song.id, version.id)
      onApplied(result.lyrics)
      setSession(null)
      setNotice(t(result.version.isVerified ? 'Version restored. It is verified.' : 'Version restored. Its lyrics require review.'))
      try {
        setVersions(await lyricsService.versions(song.id))
      } catch (reason) {
        setError(reason instanceof Error
          ? `The version was restored, but history could not be refreshed: ${reason.message}`
          : 'The version was restored, but history could not be refreshed.')
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'The lyric version could not be restored.')
    } finally {
      setWorking(false)
      setRestoringVersion('')
    }
  }

  async function restoreOriginal() {
    if (!song || !session || working) return
    setWorking(true)
    setError('')
    try {
      const next = await lyricsService.decisions(song.id, session.id, session.suggestions.map(item => ({
        itemId: item.id,
        status: 'Rejected' as const,
        suggestedText: item.originalText,
      })))
      useSession(next)
      setNotice(t('Preview restored to the Whisper wording. Apply to save this choice as a verified version.'))
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'The original wording could not be restored.')
    } finally {
      setWorking(false)
    }
  }

  const wordCount = lyricTokens(referenceText).length
  const lineCount = referenceText.split(/\r?\n/).filter(line => line.trim()).length
  const preview = previewCorrections(lines, session, drafts)
  const hasPending = session?.suggestions.some(item => item.status === 'Pending') ?? false

  return <section className={`${panel} mt-6 overflow-hidden`} aria-labelledby="reference-lyrics-title">
    <div className="flex flex-wrap items-center justify-between gap-3 border-b border-edge px-4 py-4 sm:px-5">
      <div>
        <p className="text-xs font-semibold tracking-[.16em] text-laser">{t('EVIDENCE-BASED REVIEW')}</p>
        <h2 id="reference-lyrics-title" className="mt-1 font-display text-xl font-bold">{t('Reference Lyrics & AI Correction')}</h2>
        <p className="mt-1 max-w-3xl text-sm text-mute">{t('A reference can also be wrong. Compare only; nothing changes the active lyrics until you review and apply it.')}</p>
      </div>
      <span className="rounded-full border border-edge bg-[#101526] px-3 py-1 text-xs text-mute">{song ? song.title : t('Select a song')}</span>
    </div>
    <div className="space-y-4 p-4 sm:p-5">
      {error && <p role="alert" className="rounded-lg border border-[#6d3048] bg-[#351526] px-3 py-2 text-sm text-[#ffb3c8]">{error}</p>}
      {aiError && <p role="alert" className="rounded-lg border border-[#8a6630] bg-[#302713] px-3 py-2 text-sm text-[#ffd27c]">{aiError}</p>}
      <label className="block text-sm font-semibold text-[#d4def4]">
        {t('Reference lyrics')}
        <textarea
          aria-label={t('Reference lyrics')}
          className={`${field} mt-2 min-h-48 w-full resize-y py-3`}
          placeholder={t('Paste a lyric source to compare. Keep the wording and line breaks you want to review.')}
          value={referenceText}
          maxLength={100000}
          onChange={event => { setReferenceText(event.target.value); setSession(null); setNotice('') }}
          disabled={!song || loading || working}
        />
      </label>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-xs text-mute">{lineCount} {t('lines')} · {wordCount} {t('words')} · {t('NFC comparison preserves Vietnamese diacritics and punctuation')}</p>
        <div className="flex flex-wrap gap-2">
          <button className={secondary} disabled={!song || loading || working} onClick={() => void pasteReference()}>{t('Paste')}</button>
          <button className={secondary} disabled={!song || loading || working} onClick={() => { setReferenceText(''); setSession(null); setNotice(t('Reference input cleared.')) }}>{t('Clear')}</button>
          <button className={primary} disabled={!song || loading || working || !referenceText.trim()} onClick={() => void compareAndAnalyze()}>
            <Sparkles size={16} />{working ? t('Working…') : t('Compare & Analyze')}
          </button>
        </div>
      </div>
      {loading && <p role="status" className="text-sm text-mute">{t('Loading saved reference and version history…')}</p>}
      {notice && <p role="status" aria-live="polite" className="text-sm text-[#82f2c3]">{notice}</p>}

      {session && <div className="space-y-4 border-t border-edge pt-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="font-display text-lg font-bold">{t('Comparison results')}</h3>
            <p className="text-xs text-mute">{session.suggestions.length} {t('changed span(s)')} · {t('status')} {t(session.status)} · {t('pending suggestions are not applied')}</p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button className={secondary} disabled={working || session.suggestions.length === 0} onClick={() => void decideAll('Accepted')}>{t('Accept All')}</button>
            <button className={secondary} disabled={working || session.suggestions.length === 0} onClick={() => void decideAll('Rejected')}>{t('Reject All')}</button>
            <button className={secondary} disabled={working || session.suggestions.length === 0} onClick={() => void restoreOriginal()}>{t('Restore Original')}</button>
            <button className={primary} disabled={working || hasPending || session.status === 'Applied'} onClick={() => void applyCorrections()}>
              <Check size={16} />{working ? t('Saving…') : t('Apply reviewed lyrics')}
            </button>
          </div>
        </div>
        {session.suggestions.length === 0
          ? <p className="rounded-xl border border-edge bg-[#101526] px-4 py-5 text-sm text-mute">{t('The normalized Whisper and reference text match. You can still preview and apply them as a verified version.')}</p>
          : <div className="space-y-3">
            {session.suggestions.map(item => <article key={item.id} className="rounded-xl border border-edge bg-[#101526] p-3 sm:p-4">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <span className={`rounded-full px-2.5 py-1 text-xs font-semibold ${item.status === 'Accepted' ? 'bg-[#12362d] text-[#82f2c3]' : item.status === 'Rejected' ? 'bg-[#343744] text-[#a0aac5]' : 'bg-[#302713] text-[#ffd27c]'}`}>
                  {t(item.status === 'Pending' ? 'NEEDS REVIEW' : item.status.toUpperCase())}
                </span>
                <span className="text-xs text-mute">{item.errorType} · {differenceTime(item, lines)}</span>
              </div>
              <div className="grid gap-2 md:grid-cols-2">
                <div className="rounded-lg border border-[#6d3048] bg-[#351526]/70 p-3">
                  <p className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-[#ffb3c8]">{t('Whisper Lyrics · original')}</p>
                  <p className="whitespace-pre-wrap text-sm">{item.originalText || t('(no recognized words)')}</p>
                </div>
                <div className="rounded-lg border border-[#286349] bg-[#12362d]/70 p-3">
                  <p className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-[#82f2c3]">{t('Reference Lyrics · evidence')}</p>
                  <p className="whitespace-pre-wrap text-sm">{item.referenceText || t('(no reference words)')}</p>
                </div>
              </div>
              <label className="mt-3 block text-xs font-semibold text-[#ffd27c]">
                {t('AI proposal · editable; verify before accepting')}
                <textarea
                  aria-label={`AI suggestion ${item.sequence + 1}`}
                  className={`${field} mt-1 min-h-16 w-full py-2`}
                  value={drafts[item.id] ?? item.suggestedText}
                  maxLength={4000}
                  disabled={working || session.status === 'Applied'}
                  onChange={event => setDrafts(current => ({ ...current, [item.id]: event.target.value }))}
                />
              </label>
              <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                <p className="min-w-0 flex-1 text-xs leading-5 text-mute">
                  {item.reason}{item.confidenceScore !== null ? ` · confidence hint ${Math.round(item.confidenceScore * 100)}% (not a probability)` : ''}
                </p>
                <div className="flex gap-2">
                  <button className={`${secondary} min-h-9 px-2.5 text-xs`} disabled={working || session.status === 'Applied'} onClick={() => void updateDecision(item, 'Accepted')}><Check size={14} />{t('Accept')}</button>
                  <button className={`${secondary} min-h-9 px-2.5 text-xs`} disabled={working || session.status === 'Applied'} onClick={() => void updateDecision(item, 'Rejected')}><X size={14} />{t('Reject')}</button>
                </div>
              </div>
            </article>)}
          </div>}
        <div className="rounded-xl border border-edge bg-[#0d1322] p-3 sm:p-4">
          <h4 className="font-display font-bold">{t('Preview · accepted changes only')}</h4>
          <p className="mt-2 whitespace-pre-wrap text-sm leading-6 text-[#d4def4]">{preview || t('No lyrics to preview.')}</p>
          {session.suggestions.some(item => item.status === 'Accepted') && <p className="mt-2 text-xs text-mute">{t('Line timestamps remain unchanged. Insertions, deletions, and multi-word edits are marked for realignment; the player will not animate unaligned lyrics.')}</p>}
        </div>
      </div>}

      {versions.length > 0 && <div className="border-t border-edge pt-4">
        <h3 className="font-display font-bold">{t('Lyrics history')}</h3>
        <div className="mt-2 space-y-2">
          {versions.map(version => <div key={version.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-edge bg-[#101526] px-3 py-2">
            <span className="text-sm text-[#d4def4]">v{version.versionNumber} · {t(version.versionType)}{version.isVerified ? ` · ${t('verified')}` : ` · ${t('review required')}`} · {new Date(version.createdAt).toLocaleString()}</span>
            <button className={`${secondary} min-h-9 px-2.5 text-xs`} disabled={working} onClick={() => void restoreVersion(version)}>
              {restoringVersion === version.id ? t('Restoring…') : t('Restore')}
            </button>
          </div>)}
        </div>
      </div>}
    </div>
  </section>
}

function ProcessingStudio() {
  const { activeJob, songs, enqueue, cancelJob, processing, refresh, setError } = useStudio()
  const { t } = useLocale()
  const [selected, setSelected] = useState('')
  const [file, setFile] = useState<File | null>(null)
  const [uploading, setUploading] = useState(false)
  const uploadedSongs = songs.filter(item => item.tracks.some(track => track.trackType === 'Original'))
  useEffect(() => {
    if (!uploadedSongs.some(item => item.id === selected))
      setSelected(uploadedSongs[0]?.id ?? '')
  }, [selected, uploadedSongs])
  async function startProcessing(e: FormEvent) {
    e.preventDefault()
    if (uploading) return
    setUploading(true)
    try {
      let songId = selected
      if (file) {
        const uploaded = await songService.upload(file)
        songId = uploaded.id
        setFile(null)
        await refresh()
      }
      if (songId)
        await enqueue(songId)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'The audio file could not be uploaded.')
    } finally {
      setUploading(false)
    }
  }
  return <>
    <PageTitle tag="NEURAL ENGINE" title="AI Processing Studio" detail="Separate vocals and transcribe audio you own or are authorized to process. A YouTube link needs its own authorized audio upload." />
    <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_340px]">
      <section className={`${panel} flex min-h-[320px] flex-col justify-center overflow-hidden bg-[radial-gradient(ellipse_at_center,#142648,#100f24_72%)] p-5 sm:p-7`}>
        <div className="flex items-center gap-2 text-sm font-semibold text-violetbeam"><AudioLines size={18} /> {t('AUDIO PROCESSING')}</div>
        <Wave count={67} className="my-7 h-32!" live={processing} />
        {activeJob ? <button onClick={() => void cancelJob(activeJob.id)} className={`${secondary} self-start`}><X size={17} /> {t('Cancel processing')}</button> :
          <form onSubmit={startProcessing} className="flex flex-wrap items-end gap-2">
            <label className="flex min-w-0 flex-col gap-1 text-sm text-mute">{t('Uploaded audio')}<select value={selected} onChange={e => setSelected(e.target.value)} className={field}><option value="">{t('Choose an uploaded song')}</option>{uploadedSongs.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}</select></label>
            <label className="flex min-w-0 flex-col gap-1 text-sm text-mute">{t('Or choose an audio file')}<input type="file" accept=".wav,.mp3,.flac,.m4a,.aac,.ogg,.webm,audio/*" onChange={e => setFile(e.target.files?.[0] ?? null)} className={`${field} max-w-full`} /></label>
            <button className={primary} type="submit" disabled={uploading || (!selected && !file)}><Sparkles size={17} />{uploading ? t('Uploading…') : t('Run AI processing')}</button>
          </form>}
      </section>
      <ProcessingCard />
    </div>
    <TranscriptEditor song={uploadedSongs.find(item => item.id === selected)} />
    <section className="mt-6"><SectionTitle icon={History} title="Processing History" /><JobHistory /></section>
  </>
}

function Library() {
  const { songs, favorites, recent, query, setQuery, select, effects, favorite, deleteSong, song: current, playing, toggle, lists } = useStudio()
  const { t } = useLocale()
  const { pathname, search } = useLocation()
  const view = new URLSearchParams(search).get('view') ?? 'all'
  const [status, setStatus] = useState('all')
  const [sort, setSort] = useState('default')
  const navigate = useNavigate()
  const reduced = useReducedMotion()
  let entries = withQuery(view === 'favorites' ? songs.filter(s => favorites.includes(s.id)) : view === 'recent' ? recent.map(id => songs.find(s => s.id === id)!).filter(Boolean) : songs, query)
  if (status !== 'all') entries = entries.filter(s => s.status === status)
  if (sort === 'title') entries = [...entries].sort((a, b) => a.title.localeCompare(b.title))
  if (sort === 'duration') entries = [...entries].sort((a, b) => b.duration - a.duration)
  return <>
    <PageTitle tag="YOUR SOUND" title="My Music Library" detail="Browse your favorites, recently played songs, and previews." />
    <div className="mb-5 flex flex-wrap items-center gap-2">
      {[['all', 'All songs'], ['favorites', 'Favorites'], ['recent', 'Recent'], ['playlists', 'Playlists']].map(([key, label]) => <Link key={key} aria-current={key === view ? 'page' : undefined} to={`${pathname}?view=${key}`} className={key === view ? primary : secondary}>{t(label)}</Link>)}
    </div>
    {view === 'playlists' ? <div className="grid grid-cols-2 gap-4 md:grid-cols-4">{lists.filter(l => l.title.toLowerCase().includes(query.toLowerCase())).map(l => <ListCard key={l.id} list={l} />)}</div> : <>
      <div className="mb-4 flex flex-wrap gap-3">
        <label className="flex min-w-0 flex-col gap-1 text-sm text-mute">{t('Search library')}<input className={field} value={query} onChange={e => setQuery(e.target.value)} placeholder={t('Track or artist')} /></label>
        <label className="flex flex-col gap-1 text-sm text-mute">{t('Processing status')}<select className={field} value={status} onChange={e => setStatus(e.target.value)}><option value="all">{t('All statuses')}</option><option>{t('Ready')}</option><option value="In queue">{t('Processing')}</option><option>{t('Uploaded')}</option><option>{t('Failed')}</option><option>{t('Preview')}</option></select></label>
        <label className="flex flex-col gap-1 text-sm text-mute"><span className="flex items-center gap-1"><ArrowDownUp size={13} /> {t('Sort')}</span><select className={field} value={sort} onChange={e => setSort(e.target.value)}><option value="default">{t('Default order')}</option><option value="title">{t('Title A–Z')}</option><option value="duration">{t('Longest first')}</option></select></label>
      </div>
      <p className="mb-3 text-sm text-mute">{entries.length} {t(entries.length === 1 ? 'track' : 'tracks')}</p>
      {entries.length === 0 && <p className={`${panel} p-5 text-sm text-mute`}>{t('No tracks found. Try another search or filter.')}</p>}
      <div className="grid grid-cols-1 gap-4 min-[460px]:grid-cols-2 md:grid-cols-3 xl:grid-cols-4">
        {entries.map(song => <motion.article whileHover={effects && !reduced ? { y: -6, rotateY: -5, rotateX: 5 } : undefined} style={{ transformPerspective: 780 }} className={`${panel} min-w-0 overflow-hidden`} key={song.id}>
          <div className="relative"><Art art={song.art} url={song.thumbnailUrl} className="aspect-[1.5]" /><div className="absolute top-2 left-2"><Status status={song.status} /></div><button aria-label={`${current.id === song.id && playing ? 'Pause' : 'Play'} ${song.title}`} className="absolute right-3 bottom-3 grid size-11 place-items-center rounded-full bg-laser text-space" onClick={() => { if (song.videoId) { select(song, false); navigate('/karaoke') } else if (current.id === song.id) toggle(); else select(song) }}>{current.id === song.id && playing ? <Pause size={18} fill="currentColor" /> : <Play size={18} fill="currentColor" />}</button></div>
          <div className="flex items-center justify-between gap-2 p-3"><div className="min-w-0"><h2 className="truncate font-display text-lg font-bold">{song.title}</h2><p className="truncate text-sm text-mute">{song.artist}{song.duration ? ` · ${time(song.duration)}` : ''}</p></div><div className="flex shrink-0"><button aria-label={`Favorite ${song.title}`} aria-pressed={favorites.includes(song.id)} className={`${iconButton} ${favorites.includes(song.id) ? 'text-[#ff82bd]' : ''}`} onClick={() => void favorite(song.id)}><Heart size={18} fill={favorites.includes(song.id) ? 'currentColor' : 'none'} /></button><button aria-label={`Delete ${song.title}`} className={`${iconButton} text-mute hover:text-[#ff9dbc]`} onClick={() => { if (window.confirm(`Delete “${song.title}” and its audio files?`)) void deleteSong(song.id) }}><Trash2 size={17} /></button></div></div>
        </motion.article>)}
      </div>
    </>}
  </>
}

function Playlists() {
  const { lists, songs, query, refresh, setError } = useStudio()
  const { t } = useLocale()
  const { id } = useParams()
  const list = lists.find(l => l.id === id)
  const dialog = useRef<HTMLDialogElement>(null)
  const openedBy = useRef<HTMLElement | null>(null)
  const [name, setName] = useState('')
  const [selected, setSelected] = useState<string[]>([])
  const navigate = useNavigate()
  function open(edit = false) {
    openedBy.current = document.activeElement as HTMLElement | null
    setName(edit && list ? list.title : '')
    setSelected(edit && list ? [...list.songs] : [])
    dialog.current?.showModal()
  }
  async function save(e: FormEvent) {
    e.preventDefault()
    const title = name.trim()
    if (!title) return
    try {
      if (list) {
        await playlistService.update(list.id, {
          name: title,
          description: list.description,
          coverImage: list.coverImage,
          songIds: selected,
        })
        await refresh()
      } else {
        const created = await playlistService.create({ name: title, description: 'CUSTOM', songIds: selected })
        await refresh()
        navigate(`/playlists/${created.id}`)
      }
      dialog.current?.close()
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'The playlist could not be saved.')
    }
  }
  async function deletePlaylist() {
    if (!list) return
    try {
      await playlistService.delete(list.id)
      await refresh()
      dialog.current?.close()
      navigate('/playlists')
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'The playlist could not be deleted.')
    }
  }
  return <>
    <PageTitle tag="CURATED COLLECTIONS" title={list?.title ?? 'Playlists'} detail={list ? `${list.description} · ${list.songs.length} tracks` : 'Build a set list and give your next session a sound of its own.'}>
      <div className="flex flex-wrap gap-2">{list && <Link className={secondary} to="/playlists">{t('All playlists')}</Link>}<button className={primary} onClick={() => open(!!list)}><Plus size={17} />{t(list ? 'Edit playlist' : 'New playlist')}</button></div>
    </PageTitle>
    {list ? <SongRows songs={withQuery(songs.filter(s => list.songs.includes(s.id)), query)} /> :
      <div className="grid grid-cols-2 gap-4 md:grid-cols-3 xl:grid-cols-4">{lists.filter(l => `${l.title} ${l.description}`.toLowerCase().includes(query.trim().toLowerCase())).map(l => <ListCard key={l.id} list={l} />)}</div>}
    <dialog ref={dialog} aria-labelledby="playlist-dialog-title" onClose={() => openedBy.current?.focus()} className={`${panel} fixed inset-0 m-auto max-h-[85dvh] w-[min(92vw,480px)] overflow-auto p-5 text-white backdrop:bg-[#02040c]/85`}>
      <form onSubmit={save}>
        <div className="flex items-center justify-between"><h2 id="playlist-dialog-title" className="font-display text-2xl font-bold">{t(list ? 'Edit playlist' : 'New playlist')}</h2><button type="button" aria-label={t('Close playlist editor')} onClick={() => dialog.current?.close()} className={iconButton}><X size={19} /></button></div>
        <label className="mt-3 flex flex-col gap-1 text-sm">{t('Playlist name')}<input autoFocus className={field} value={name} maxLength={60} required onChange={e => setName(e.target.value)} /></label>
        <fieldset className="mt-4"><legend className="text-sm text-mute">{t('Include tracks')}</legend>{songs.map(s => <label key={s.id} className="flex min-h-11 cursor-pointer items-center gap-3 border-b border-edge text-sm"><input className="size-4 accent-laser" type="checkbox" checked={selected.includes(s.id)} onChange={() => setSelected(ids => ids.includes(s.id) ? ids.filter(i => i !== s.id) : [...ids, s.id])} /><span>{s.title}</span></label>)}</fieldset>
        <div className="mt-5 flex flex-wrap justify-between gap-2">{list && <button type="button" className={`${secondary} text-[#ffa3bf]`} onClick={() => void deletePlaylist()}>{t('Delete playlist')}</button>}<button type="submit" className={`${primary} ml-auto`} disabled={!name.trim()}><Check size={17} /> {t('Save playlist')}</button></div>
      </form>
    </dialog>
  </>
}

function MixSliders({ compact = false }: { compact?: boolean }) {
  const { mix, setMix } = useStudio()
  const { t } = useLocale()
  const update = (key: MixKey, value: number) => setMix(previous => ({ ...previous, [key]: value }))
  return <div className={compact ? 'grid gap-1' : 'grid gap-3 sm:grid-cols-2'}>{mixerControls.map(c => <label key={c.key} className={`${compact ? 'py-1' : 'rounded-xl border border-edge bg-[#10162a] px-4 py-3'} block text-sm`}>
    <span className="flex items-center justify-between gap-2"><span>{t(c.label)}</span><span className="whitespace-nowrap font-display text-laser">{mix[c.key]}{c.unit}</span></span>
    <input type="range" min={c.min} max={c.max} step={1} value={mix[c.key]} onChange={e => update(c.key, Number(e.target.value))} className="block h-11 w-full cursor-pointer" />
  </label>)}</div>
}

function Transport({ compact = false }: { compact?: boolean }) {
  const { repeat, setRepeat, shuffle, setShuffle, skip, toggle, playing } = useStudio()
  return <div className="flex items-center justify-center gap-0.5 sm:gap-1">
    <button className={`${iconButton} ${compact ? 'hidden sm:inline-flex' : ''} ${shuffle ? 'text-laser' : ''}`} aria-label="Shuffle track skips" aria-pressed={shuffle} onClick={() => setShuffle(!shuffle)}><Shuffle size={16} /></button>
    <button className={iconButton} aria-label="Previous track" onClick={() => skip(-1)}><SkipBack size={18} fill="currentColor" /></button>
    <button className="grid size-11 shrink-0 place-items-center rounded-full bg-laser text-space shadow-[0_0_20px_#00e5ff35] transition hover:bg-[#94f5ff]" aria-label={playing ? 'Pause' : 'Play'} onClick={toggle}>{playing ? <Pause size={20} fill="currentColor" /> : <Play size={19} fill="currentColor" />}</button>
    <button className={iconButton} aria-label="Next track" onClick={() => skip(1)}><SkipForward size={18} fill="currentColor" /></button>
    <button className={`${iconButton} ${compact ? 'hidden sm:inline-flex' : ''} ${repeat ? 'text-laser' : ''}`} aria-label="Repeat track" aria-pressed={repeat} onClick={() => setRepeat(!repeat)}><Repeat2 size={16} /></button>
  </div>
}

function Timeline({ compact = false }: { compact?: boolean }) {
  const { song, position, seek } = useStudio()
  const { t } = useLocale()
  if (!song.duration) return null
  return <div className="flex min-w-0 items-center gap-2 font-display text-xs text-mute">
    <span className="w-8 shrink-0 text-right tabular-nums">{time(position)}</span><div className="relative flex min-w-0 flex-1 items-center" style={{ '--fill': `${100 * position / song.duration}%` } as CSSProperties}>
      <div aria-hidden className="pointer-events-none absolute inset-x-0 h-1 rounded-full bg-[linear-gradient(to_right,#00e5ff_var(--fill),#283550_var(--fill))]" />
      <input aria-label={t('Playback position')} aria-valuetext={`${time(position)} ${t('of')} ${time(song.duration)}`} type="range" min={0} max={song.duration} step={.1} className={`relative w-full min-w-0 cursor-pointer appearance-none bg-transparent [&::-moz-range-thumb]:size-3 [&::-moz-range-thumb]:rounded-full [&::-moz-range-thumb]:border-0 [&::-moz-range-thumb]:bg-laser [&::-webkit-slider-thumb]:size-3 [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-laser ${compact ? 'h-8 lg:h-11' : 'h-11'}`} value={position} onChange={e => seek(Number(e.target.value))} />
    </div><span className="w-8 shrink-0 tabular-nums">{time(song.duration)}</span>
  </div>
}

function MiniPlayer() {
  const { song, favorites, favorite, volume, setVolume, playing } = useStudio()
  const previousVolume = useRef(72)
  return <footer aria-label="Mini player" className="fixed right-0 bottom-0 left-0 z-30 grid min-h-[80px] grid-cols-[minmax(0,1fr)_auto] items-center gap-x-1 border-t border-[#253453] bg-[#0b1020]/98 px-3 py-2 shadow-[0_-10px_32px_#03050a70] sm:gap-x-3 sm:px-6 lg:mx-3 lg:mb-2 lg:grid-cols-[minmax(0,1fr)_minmax(0,460px)_minmax(0,1fr)] lg:rounded-2xl lg:border lg:px-4">
    <div className="flex min-w-0 items-center gap-2 sm:gap-3"><Link to="/karaoke" aria-label={`Open karaoke player: ${song.title}`} className="flex min-w-0 items-center gap-2 sm:gap-3"><Art art={song.art} url={song.thumbnailUrl} className="size-11 shrink-0 rounded-lg border border-edge sm:size-12" /><span className="min-w-0"><strong className="block truncate text-sm">{song.title}</strong><small className="block truncate text-sm text-mute">{song.artist}</small></span></Link><button onClick={() => void favorite(song.id)} aria-pressed={favorites.includes(song.id)} aria-label="Favorite current track" className={`${iconButton} hidden md:inline-flex ${favorites.includes(song.id) ? 'text-[#ff82bd]' : ''}`}><Heart size={17} fill={favorites.includes(song.id) ? 'currentColor' : 'none'} /></button><Wave count={8} live={playing} className="hidden h-5! w-10 2xl:flex" /></div>
    <div className="contents lg:flex lg:flex-col lg:justify-center"><Transport compact /><div className="col-span-full min-w-0"><Timeline compact /></div></div>
    <div className="hidden min-w-0 items-center justify-end gap-1 lg:flex">
      <button className={iconButton} aria-label={volume ? 'Mute' : 'Unmute'} onClick={() => { if (volume) { previousVolume.current = volume; setVolume(0) } else setVolume(previousVolume.current) }}>{volume ? <Volume2 size={18} /> : <VolumeX size={18} />}</button><input aria-label="Master volume" type="range" min={0} max={100} value={volume} onChange={e => setVolume(Number(e.target.value))} className="h-11 w-[70px] xl:w-[90px]" /><Link to="/mixer" aria-label="Audio controls" className={iconButton}><SlidersHorizontal size={18} /></Link><Link to="/karaoke" aria-label="Open karaoke stage" className={iconButton}><Maximize size={17} /></Link>
    </div>
  </footer>
}

type SongShelf = 'all' | 'uploads' | 'youtube' | 'youtube-search' | 'favorites' | 'popular' | 'recent-added' | 'recently-played'

function SongSelectionPanel({ close }: { close: () => void }) {
  const { songs, song, favorites, favorite, recent, setSongs, select, addToQueue, loading, notify } = useStudio()
  const { t } = useLocale()
  const [shelf, setShelf] = useState<SongShelf>('youtube-search')
  const [search, setSearch] = useState('')
  const [youtubeSearchInput, setYoutubeSearchInput] = useState('')
  const [youtubeQuery, setYoutubeQuery] = useState('nhạc hot')
  const [activeCategory, setActiveCategory] = useState('hot')
  const [popularSongs, setPopularSongs] = useState<Song[]>([])
  const [popularLoading, setPopularLoading] = useState(false)
  const [popularError, setPopularError] = useState('')
  const [youtubeResults, setYoutubeResults] = useState<ApiYouTubeSearchResult[]>([])
  const [youtubeLoading, setYoutubeLoading] = useState(false)
  const [youtubeError, setYoutubeError] = useState('')
  const [busyVideoId, setBusyVideoId] = useState('')
  const reducedMotion = useReducedMotion()
  const searchInput = useRef<HTMLInputElement>(null)
  useEffect(() => {
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    searchInput.current?.focus()
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') close()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.body.style.overflow = previousOverflow
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [close])
  useEffect(() => {
    if (shelf !== 'popular') return
    const controller = new AbortController()
    setPopularLoading(true)
    setPopularError('')
    songService.list(search, 0, 100, 'popular', controller.signal).then(page => {
      setPopularSongs(page.items.map(mapSong))
    }).catch(reason => {
      if (!controller.signal.aborted)
        setPopularError(reason instanceof Error ? reason.message : 'Popular songs could not be loaded.')
    }).finally(() => {
      if (!controller.signal.aborted)
        setPopularLoading(false)
    })
    return () => controller.abort()
  }, [shelf, search])
  useEffect(() => {
    if (shelf !== 'youtube-search') return
    if (!youtubeQuery.trim()) {
      setYoutubeResults([])
      setYoutubeError('')
      setYoutubeLoading(false)
      return
    }
    const controller = new AbortController()
    setYoutubeResults([])
    setYoutubeError('')
    setYoutubeLoading(true)
    youtubeService.search(youtubeQuery, controller.signal, 20).then(setYoutubeResults).catch(reason => {
      if (!controller.signal.aborted)
        setYoutubeError(reason instanceof Error ? reason.message : 'YouTube search could not be completed.')
    }).finally(() => {
      if (!controller.signal.aborted)
        setYoutubeLoading(false)
    })
    return () => controller.abort()
  }, [shelf, youtubeQuery])
  function submitYoutubeSearch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const query = youtubeSearchInput.trim()
    if (!query || youtubeLoading) return
    setActiveCategory('')
    setYoutubeQuery(query)
  }
  function selectYoutubeCategory(category: (typeof youtubeCategories)[number]) {
    setActiveCategory(category.id)
    setYoutubeSearchInput(category.label)
    setYoutubeQuery(category.query)
  }
  async function getYoutubeSong(result: ApiYouTubeSearchResult) {
    const existing = songs.find(item => item.videoId === result.videoId)
    const target = existing ?? mapSong(await songService.addYouTube(`https://www.youtube.com/watch?v=${result.videoId}`))
    if (!existing)
      setSongs(items => items.some(item => item.id === target.id) ? items : [target, ...items])
    return target
  }
  async function playYoutubeResult(result: ApiYouTubeSearchResult) {
    setBusyVideoId(result.videoId)
    setYoutubeError('')
    try {
      select(await getYoutubeSong(result), true)
      close()
    } catch (reason) {
      setYoutubeError(reason instanceof Error ? reason.message : 'The YouTube video could not be played.')
    } finally {
      setBusyVideoId('')
    }
  }
  async function queueYoutubeResult(result: ApiYouTubeSearchResult) {
    setBusyVideoId(result.videoId)
    setYoutubeError('')
    try {
      if (!await addToQueue(await getYoutubeSong(result)))
        setYoutubeError('The YouTube video could not be added to the queue.')
    } catch (reason) {
      setYoutubeError(reason instanceof Error ? reason.message : 'The YouTube video could not be added to the queue.')
    } finally {
      setBusyVideoId('')
    }
  }
  const tabs: { id: SongShelf; label: string; icon: typeof Music2 }[] = [
    { id: 'youtube-search', label: 'Search YouTube', icon: Search },
    { id: 'all', label: 'All songs', icon: Music2 },
    { id: 'favorites', label: 'Favorites', icon: Heart },
    { id: 'popular', label: 'Popular Songs', icon: Sparkles },
    { id: 'recent-added', label: 'Recently Added', icon: History },
    { id: 'recently-played', label: 'Recently Played', icon: AudioLines },
    { id: 'uploads', label: 'Uploads', icon: Headphones },
    { id: 'youtube', label: 'YouTube', icon: Youtube },
  ]
  let visible = shelf === 'popular' ? [...popularSongs] : shelf === 'youtube-search' ? [] : [...songs]
  if (shelf === 'uploads') visible = visible.filter(item => item.sourceType === 'Upload')
  if (shelf === 'youtube') visible = visible.filter(item => item.sourceType === 'YouTube')
  if (shelf === 'favorites') visible = visible.filter(item => favorites.includes(item.id))
  if (shelf === 'recent-added') visible.sort((a, b) => Date.parse(b.addedAt ?? '') - Date.parse(a.addedAt ?? ''))
  if (shelf === 'recently-played') visible = recent.map(id => songs.find(item => item.id === id)).filter((item): item is Song => !!item)
  visible = visible.filter(item => `${item.title} ${item.artist}`.toLowerCase().includes(search.trim().toLowerCase()))
  const selectedTab = tabs.find(tab => tab.id === shelf)?.label ?? 'All songs'
  const youtubeSearch = shelf === 'youtube-search'
  const inputValue = youtubeSearch ? youtubeSearchInput : search
  return <motion.div
    className="fixed inset-0 z-50 flex items-center justify-center bg-[#02040c]/80 p-2 backdrop-blur-sm sm:p-5"
    initial={{ opacity: 0 }}
    animate={{ opacity: 1 }}
    exit={{ opacity: 0 }}
    onMouseDown={event => { if (event.target === event.currentTarget) close() }}
  >
    <motion.aside
      role="dialog"
      aria-modal="true"
      aria-labelledby="song-picker-title"
      initial={reducedMotion ? false : { opacity: 0, scale: 0.96, y: 18 }}
      animate={{ opacity: 1, scale: 1, y: 0 }}
      exit={reducedMotion ? undefined : { opacity: 0, scale: 0.97, y: 12 }}
      transition={reducedMotion ? { duration: 0 } : { type: 'spring', damping: 28, stiffness: 260 }}
      className="flex max-h-[92dvh] w-[min(96vw,1280px)] flex-col overflow-hidden rounded-2xl border border-edge bg-[#0b1020] shadow-[0_24px_100px_#03050acc]"
    >
      <header className="flex items-center justify-between gap-3 border-b border-edge px-4 py-4 sm:px-6">
        <div><p className="text-xs font-semibold tracking-[.18em] text-laser">{t('SOURCE EXPLORER')}</p><h2 id="song-picker-title" className="mt-1 font-display text-xl font-bold sm:text-2xl">{t('Choose a song')}</h2></div>
        <button className={iconButton} aria-label="Close song selection" onClick={close}><X size={20} /></button>
      </header>
      <div className="border-b border-edge p-4 sm:px-6">
        <form onSubmit={event => { if (youtubeSearch) submitYoutubeSearch(event); else event.preventDefault() }} className="max-w-4xl">
          <label htmlFor="karaoke-song-search" className="mb-2 flex items-center gap-2 text-sm font-medium"><Search size={18} className="text-laser" />{t(youtubeSearch ? 'Search YouTube videos' : 'Search title or artist…')}</label>
          <div className="flex flex-col gap-2 sm:flex-row">
            <input id="karaoke-song-search" ref={searchInput} className={`${field} min-h-13 flex-1`} placeholder={t(youtubeSearch ? 'Enter a song, artist, or search term' : 'Search title or artist…')} value={inputValue} onChange={event => youtubeSearch ? setYoutubeSearchInput(event.target.value) : setSearch(event.target.value)} />
            {youtubeSearch && <button className={primary} type="submit" disabled={!youtubeSearchInput.trim() || youtubeLoading}><Search size={17} />{youtubeLoading ? t('Searching YouTube…') : t('Search videos')}</button>}
            {inputValue && <button type="button" className={secondary} aria-label={t('Clear song search')} onClick={() => youtubeSearch ? (setYoutubeSearchInput(''), setYoutubeQuery(''), setActiveCategory('')) : setSearch('')}><X size={16} />{t('Clear search')}</button>}
          </div>
        </form>
        {youtubeSearch ? <>
          <div className="mt-4">
            <p className="mb-2 text-xs font-semibold tracking-wide text-mute">{t('Browse karaoke by genre')}</p>
            <div className="flex gap-2 overflow-x-auto pb-1" role="group" aria-label={t('Karaoke categories')}>
              {youtubeCategories.map(category => <button key={category.id} type="button" aria-pressed={activeCategory === category.id} className={`min-h-9 shrink-0 rounded-full border px-3 text-xs font-medium transition ${activeCategory === category.id ? 'border-laser/40 bg-laser/10 text-laser' : 'border-edge bg-[#11172a] text-mute hover:border-laser/30 hover:text-white'}`} onClick={() => selectYoutubeCategory(category)}>{t(category.label)}</button>)}
              <button type="button" className="min-h-9 shrink-0 rounded-full border border-edge bg-[#11172a] px-3 text-xs font-medium text-mute hover:text-white" onClick={() => setShelf('all')}>{t('My Library')}</button>
            </div>
          </div>
        </> : <>
          <div className="mt-3 flex gap-2 overflow-x-auto pb-1" aria-label="Song collections">
            {tabs.map(({ id, label, icon: Icon }) => <button key={id} onClick={() => setShelf(id)} aria-pressed={shelf === id} className={`inline-flex min-h-9 shrink-0 items-center gap-1.5 rounded-full border px-3 text-xs font-medium transition ${shelf === id ? 'border-laser/40 bg-laser/10 text-laser' : 'border-edge bg-[#11172a] text-mute hover:text-white'}`}><Icon size={14} />{t(label)}</button>)}
          </div>
          <p className="mt-2 text-xs text-mute">{t('Categories are based on the source type available in your library.')}</p>
        </>}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-4 sm:px-6">
        <div className="mb-3 flex items-center justify-between gap-3"><h3 className="font-display font-semibold">{t(selectedTab)}</h3><span className="text-xs text-mute">{shelf === 'youtube-search' ? youtubeResults.length : visible.length} {t((shelf === 'youtube-search' ? youtubeResults.length : visible.length) === 1 ? 'track' : 'tracks')}</span></div>
        {shelf === 'youtube-search' ? youtubeLoading ? <p role="status" className="py-8 text-center text-sm text-mute">{t('Searching YouTube…')}</p> : youtubeError ? <p role="alert" className="rounded-xl border border-[#6d3048] bg-[#351526] px-5 py-6 text-sm text-[#ffb3c8]">{youtubeError}</p> : youtubeResults.length === 0 ? <div className="rounded-xl border border-edge bg-[#10162a] px-5 py-8 text-center"><Search size={24} className="mx-auto text-laser" /><p className="mt-3 font-semibold">{t(youtubeQuery.trim() ? 'No videos found. Try another search.' : 'Enter a song or artist to search YouTube.')}</p></div> : <ul className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
          {youtubeResults.map(result => <li key={result.videoId} className="flex min-w-0 flex-col overflow-hidden rounded-xl border border-edge bg-[#101526] transition hover:border-laser/40 hover:shadow-[0_8px_32px_#00e5ff12]">
            <button type="button" className="group relative aspect-video w-full overflow-hidden text-left" disabled={!!busyVideoId} onClick={() => void playYoutubeResult(result)} aria-label={`${t('Play video')}: ${result.title}`}>
              <Art url={result.thumbnailUrl} art={7} className="size-full transition-transform duration-300 group-hover:scale-105" />
              <span className="absolute inset-0 grid place-items-center bg-black/20 text-white transition group-hover:bg-black/35"><span className="grid size-12 place-items-center rounded-full border border-white/50 bg-black/35 backdrop-blur">{busyVideoId === result.videoId ? <Activity size={20} className="animate-pulse" /> : <Play size={20} fill="currentColor" />}</span></span>
            </button>
            <div className="flex min-h-[132px] flex-1 flex-col p-3">
              <p className="line-clamp-2 min-h-10 text-sm font-semibold">{result.title}</p>
              <p className="mt-1 truncate text-xs text-mute">{result.artist}</p>
              <div className="mt-auto flex flex-wrap gap-2 pt-3">
                <button className={`${primary} min-h-9 px-3 text-xs`} disabled={!!busyVideoId} onClick={() => void playYoutubeResult(result)}><Play size={14} />{t('Play now')}</button>
                <button className={`${secondary} min-h-9 px-3 text-xs`} disabled={!!busyVideoId} onClick={() => void queueYoutubeResult(result)}><Plus size={14} />{t('Add to Queue')}</button>
              </div>
            </div>
          </li>)}
        </ul> : shelf === 'popular' && popularLoading ? <p role="status" className="py-8 text-center text-sm text-mute">{t('Loading most-played songs…')}</p> : shelf === 'popular' && popularError ? <p role="alert" className="rounded-xl border border-[#6d3048] bg-[#351526] px-5 py-6 text-sm text-[#ffb3c8]">{popularError}</p> : shelf === 'popular' && visible.length === 0 ? <div className="rounded-xl border border-edge bg-[#10162a] px-5 py-8 text-center">
          <Sparkles size={24} className="mx-auto text-violetbeam" /><p className="mt-3 font-semibold">{t(search ? 'No matching popular songs' : 'No plays recorded yet')}</p><p className="mt-1 text-sm text-mute">{t(search ? 'Try another title or artist.' : 'Songs appear here after they have been played.')}</p>
        </div> : loading && songs.length === 0 ? <p role="status" className="py-8 text-center text-sm text-mute">{t('Loading your songs…')}</p> : visible.length === 0 ? <div className="rounded-xl border border-edge bg-[#10162a] px-5 py-8 text-center">
          <Music2 size={24} className="mx-auto text-laser" /><p className="mt-3 font-semibold">{t(search ? 'No matching songs' : shelf === 'favorites' ? 'No favorites yet' : shelf === 'recently-played' ? 'No recently played songs' : 'No songs in this collection')}</p><p className="mt-1 text-sm text-mute">{t(search ? 'Try another title or artist.' : 'Add songs to your library to see them here.')}</p>
        </div> : <ul className="space-y-2">
          {visible.map(item => {
            const liked = favorites.includes(item.id)
            const active = song.id === item.id
            return <li key={item.id} className={`rounded-xl border p-2.5 transition ${active ? 'border-laser/35 bg-[#112033]' : 'border-edge bg-[#101526] hover:border-laser/25'}`}>
              <div className="flex min-w-0 items-center gap-3">
                <Art art={item.art} url={item.thumbnailUrl} className="size-12 shrink-0 rounded-lg" />
                <div className="min-w-0 flex-1"><p className={`truncate text-sm font-semibold ${active ? 'text-laser' : ''}`}>{item.title}</p><p className="truncate text-sm text-mute">{item.artist}</p><p className="mt-0.5 text-xs text-mute">{t(item.sourceType === 'YouTube' ? 'YouTube video' : 'Uploaded audio')}{item.duration > 0 ? ` · ${time(item.duration)}` : ''}{shelf === 'popular' ? ` · ${item.playCount} ${t(item.playCount === 1 ? 'play' : 'plays')}` : ''}</p></div>
                <button className={`${iconButton} ${liked ? 'text-[#ff82bd]' : ''}`} aria-label={`${t(liked ? 'Remove from favorites' : 'Add to favorites')} ${item.title}`} aria-pressed={liked} onClick={() => void favorite(item.id)}><Heart size={17} fill={liked ? 'currentColor' : 'none'} /></button>
              </div>
              <div className="mt-2 flex flex-wrap gap-2 pl-[60px]">
                <button className={`${primary} min-h-9 px-3 text-xs`} onClick={() => { select(item, true); close() }}><Play size={14} />{t('Play now')}</button>
                <button className={`${secondary} min-h-9 px-3 text-xs`} onClick={() => addToQueue(item.id)}><Plus size={14} />{t('Add to Queue')}</button>
                <button className={`${secondary} min-h-9 px-3 text-xs`} onClick={() => addToQueue(item.id, true)}><SkipForward size={14} />{t('Play Next')}</button>
              </div>
            </li>
          })}
        </ul>}
      </div>
    </motion.aside>
  </motion.div>
}

function KaraokeQueue({ onChooseSong }: { onChooseSong: () => void }) {
  const { queue, song, playing, removeFromQueue, moveQueueItem, dropQueueItem, clearQueue } = useStudio()
  const { t } = useLocale()
  const [dragging, setDragging] = useState<string | null>(null)
  const entries = queue.map(entry => ({ entry, song: mapSong(entry.song) }))
  return <section className={`${panel} flex min-h-[420px] flex-col overflow-hidden xl:sticky xl:top-4 xl:max-h-[calc(100dvh-180px)]`} aria-label="Song queue">
    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-edge px-4 py-3 sm:px-5">
      <div className="flex items-center gap-2"><ListMusic size={19} className="text-laser" /><h2 className="font-display text-lg font-bold">{t('Song Queue')}</h2><span className="rounded-full border border-edge bg-[#11172a] px-2 py-0.5 text-xs text-mute">{entries.length}</span></div>
      <div className="flex gap-2">
        {entries.length > 0 && <button className={`${secondary} min-h-10 px-3 text-sm`} onClick={() => void clearQueue()}>{t('Clear queue')}</button>}
        <button className={`${primary} min-h-10 px-3 text-sm`} onClick={onChooseSong}><Plus size={16} />{t('Choose a song')}</button>
      </div>
    </div>
    <div className="border-b border-edge bg-[#10162a]/70 p-4">
      <p className="mb-2 flex items-center gap-2 text-xs font-semibold tracking-[.14em] text-laser"><AudioLines size={15} />{t(playing ? 'NOW PLAYING' : 'CURRENT SONG')}</p>
      {song.id ? <div className="flex min-w-0 items-center gap-3">
        <Art art={song.art} url={song.thumbnailUrl} className="size-12 shrink-0 rounded-lg border border-edge" />
        <div className="min-w-0 flex-1"><p className="truncate text-sm font-semibold">{song.title}</p><p className="truncate text-xs text-mute">{song.artist}</p></div>
        {playing && <Wave count={9} className="h-8! w-10 shrink-0" />}
      </div> : <p className="text-sm text-mute">{t('Choose a song to start your session.')}</p>}
    </div>
    <div className="flex items-center justify-between gap-2 border-b border-edge px-4 py-3">
      <p className="font-display font-semibold">{t('Waiting to play')}</p>
      {entries.length > 1 && <p className="text-xs text-mute">{t('Drag to reorder or use the move buttons.')}</p>}
    </div>
    {entries.length === 0 ? <div className="flex flex-1 items-center gap-4 px-5 py-6 sm:px-6">
      <span className="grid size-11 shrink-0 place-items-center rounded-xl border border-violetbeam/25 bg-violetbeam/10 text-violetbeam"><Headphones size={21} /></span>
      <div><p className="font-semibold">{t('Your queue is waiting')}</p><p className="mt-1 text-sm text-mute">{t('Choose songs to add them here. The current song won’t change.')}</p></div>
    </div> : <ol className="min-h-0 flex-1 divide-y divide-edge/70 overflow-y-auto">
      {entries.map(({ entry, song: item }, index) => <li
        key={entry.id}
        draggable
        onDragStart={event => { setDragging(entry.id); event.dataTransfer.effectAllowed = 'move'; event.dataTransfer.setData('text/plain', entry.id) }}
        onDragOver={event => event.preventDefault()}
        onDrop={event => { event.preventDefault(); const source = event.dataTransfer.getData('text/plain'); if (source) void dropQueueItem(source, entry.id); setDragging(null) }}
        onDragEnd={() => setDragging(null)}
        className={`flex min-w-0 items-center gap-2 px-2 py-2 sm:gap-3 sm:px-4 ${dragging === entry.id ? 'opacity-40' : 'hover:bg-white/[.025]'}`}
      >
        <span className="w-6 shrink-0 text-center text-xs tabular-nums text-mute">{String(index + 1).padStart(2, '0')}</span>
        <Art art={item.art} url={item.thumbnailUrl} className="size-10 shrink-0 rounded-lg" />
        <div className="min-w-0 flex-1"><p className="truncate text-sm font-semibold">{item.title}</p><p className="truncate text-xs text-mute">{item.artist}{item.id === song.id ? ' · Current track' : ''}</p></div>
        <div className="flex shrink-0 items-center">
          <button className={`${iconButton} size-9`} aria-label={`Move ${item.title} up`} disabled={index === 0} onClick={() => void moveQueueItem(entry.id, -1)}><ArrowUp size={16} className={index === 0 ? 'opacity-30' : ''} /></button>
          <button className={`${iconButton} size-9`} aria-label={`Move ${item.title} down`} disabled={index === entries.length - 1} onClick={() => void moveQueueItem(entry.id, 1)}><ArrowDown size={16} className={index === entries.length - 1 ? 'opacity-30' : ''} /></button>
          <button className={`${iconButton} size-9 hover:text-[#ff82a4]`} aria-label={`Remove ${item.title} from queue`} onClick={() => void removeFromQueue(entry.id)}><Trash2 size={16} /></button>
        </div>
      </li>)}
    </ol>}
  </section>
}

function Karaoke() {
  const { song, playing, playbackLoading, position, immersive, setImmersive, effects, lyrics: currentLyrics, notify, onYouTubePlayerReady, onYouTubePlaybackStateChange, onYouTubeTimeUpdate } = useStudio()
  const { t } = useLocale()
  const reducedMotion = useReducedMotion()
  const [pickerOpen, setPickerOpen] = useState(false)
  const closePicker = useCallback(() => setPickerOpen(false), [])
  const confirmedLyrics = currentLyrics.filter(lyric => !lyric.needsReview && !lyric.needsAlignment)
  const pendingReview = currentLyrics.some(lyric => lyric.needsReview)
  const pendingAlignment = currentLyrics.some(lyric => lyric.needsAlignment)
  const { line, fraction } = lyricAt(position, confirmedLyrics)
  const { videoAutoplay, videoPlaybackKey, onVideoEnded } = useStudio()
  const videoPreview = song.sourceType === 'YouTube' && !!song.videoId
  const stageButton = useRef<HTMLButtonElement>(null)
  const stage = useRef<HTMLElement>(null)
  async function toggleFocus() {
    if (immersive) {
      setImmersive(false)
      if (document.fullscreenElement) {
        try {
          await document.exitFullscreen()
        } catch {
          notify(t('Fullscreen could not be exited.'))
        }
      }
    } else {
      setImmersive(true)
      try {
        await stage.current?.requestFullscreen?.()
      } catch {
        notify(t('Fullscreen could not be enabled; expanded view is active.'))
      }
    }
    requestAnimationFrame(() => stageButton.current?.focus())
  }
  useEffect(() => {
    const onExit = () => { if (!document.fullscreenElement) setImmersive(false) }
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !document.fullscreenElement) setImmersive(false) }
    document.addEventListener('fullscreenchange', onExit)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('fullscreenchange', onExit)
      document.removeEventListener('keydown', onKey)
      setImmersive(false)
    }
  }, [setImmersive])
  return <div>
    {!immersive && <PageTitle tag="IMMERSIVE SOUNDSTAGE" title="Karaoke Player" detail={videoPreview ? 'YouTube preview only. Upload authorized audio in Explore to create synchronized karaoke tracks.' : 'Play uploaded audio and use timestamped lyrics and vocal stems when processing is complete.'} />}
    <div className={immersive ? '' : 'grid items-start gap-5 xl:grid-cols-[minmax(0,1fr)_minmax(320px,390px)]'}>
    <motion.section
      ref={stage}
      layout
      transition={reducedMotion ? { duration: 0 } : { type: 'spring', damping: 30, stiffness: 220 }}
      className={`${panel} relative isolate flex min-w-0 flex-col overflow-hidden bg-[#0a1024] ${immersive ? 'fixed inset-0 z-[100] h-dvh w-screen max-w-none justify-between rounded-none p-2 sm:p-4' : 'min-h-[560px] p-4 sm:p-6'}`}
    >
      <div aria-hidden className="pointer-events-none absolute inset-0 -z-10 bg-[radial-gradient(ellipse_at_50%_30%,#24366a80,transparent_68%),radial-gradient(ellipse_at_bottom_right,#4d1c6470,transparent_65%)]" />
      <div className="relative z-10 flex flex-wrap items-center justify-between gap-2"><span className="flex items-center gap-2 text-xs font-semibold tracking-[.18em] text-laser"><span className="size-2 shrink-0 rounded-full bg-current shadow-[0_0_10px_currentColor]" />{t(videoPreview ? 'VIDEO PREVIEW' : 'SPATIAL STAGE')}</span><button ref={stageButton} className={secondary} onClick={() => void toggleFocus()}><AnimatePresence mode="wait" initial={false}><motion.span key={immersive ? 'exit-fullscreen' : 'enter-fullscreen'} initial={reducedMotion ? false : { opacity: 0, rotate: -35, scale: 0.75 }} animate={{ opacity: 1, rotate: 0, scale: 1 }} exit={reducedMotion ? undefined : { opacity: 0, rotate: 35, scale: 0.75 }} transition={{ duration: reducedMotion ? 0 : 0.18 }} className="grid place-items-center">{immersive ? <Minimize size={17} /> : <Maximize size={17} />}</motion.span></AnimatePresence>{t(immersive ? 'Exit fullscreen' : 'Fullscreen lyrics')}</button></div>
      {playbackLoading && <p role="status" aria-live="polite" className="mt-3 text-center text-sm text-mute">{t('Loading audio stream…')}</p>}
      {videoPreview ? <motion.div layout transition={reducedMotion ? { duration: 0 } : { type: 'spring', damping: 28, stiffness: 200 }} className={`mx-auto mt-5 flex w-full flex-col items-center ${immersive ? 'min-h-0 flex-1 justify-center' : ''}`}><Suspense fallback={<div role="status" className="grid aspect-video w-full place-items-center rounded-xl border border-edge bg-[#101526] text-sm text-mute">{t('Loading video preview…')}</div>}><YouTubeEmbed key={`${song.id}-${videoPlaybackKey}`} videoId={song.videoId!} title={song.title} autoplay={videoAutoplay} onEnded={onVideoEnded} onPlayerReady={onYouTubePlayerReady} onPlaybackStateChange={onYouTubePlaybackStateChange} onTimeUpdate={onYouTubeTimeUpdate} style={immersive ? { width: 'min(70vw, 124.44vh)', height: 'min(39.375vw, 70vh)' } : { width: 'min(70vw, 100%)' }} /></Suspense><a href={`https://www.youtube.com/watch?v=${song.videoId}`} target="_blank" rel="noreferrer" className={`${secondary} mt-3`}>{t('Open on YouTube')} <ArrowUpRight size={16} /></a></motion.div> : <>
        <div className={`grid min-h-[370px] items-center gap-5 ${immersive ? '' : 'xl:grid-cols-[minmax(0,180px)_minmax(0,1fr)_minmax(0,200px)]'}`}>
          {!immersive && <div className="mt-4 flex min-w-0 items-center gap-3 xl:block"><Art art={song.art} url={song.thumbnailUrl} className={`size-14 shrink-0 rounded-xl border border-violetbeam/35 shadow-[0_0_28px_#7656ff45] xl:aspect-square xl:h-auto xl:w-full ${effects && playing ? 'animate-[drift_5s_ease-in-out_infinite]' : ''}`} /><div className="min-w-0 xl:mt-3"><h2 className="truncate font-display text-xl font-bold">{song.title}</h2><p className="text-sm text-mute">{song.artist}</p></div></div>}
          <div className="relative min-w-0 px-1 py-5 text-center sm:px-4">
            <Wave count={59} signal className="pointer-events-none absolute inset-x-0 top-1/2 -z-10 h-40! opacity-20" live={playing} />
            {pendingReview ? <div className="mx-auto my-12 max-w-xl text-center"><p className="font-display text-lg text-[#ffd27c] sm:text-2xl">{t('Lyrics need review before karaoke display.')}</p><p className="mt-2 text-sm text-mute">{t('Listen to the vocal segments and confirm or edit them in AI Studio.')}</p><Link className={`${secondary} mt-4`} to="/studio">{t('Review transcript')}</Link></div> : pendingAlignment ? <div className="mx-auto my-12 max-w-xl text-center"><p className="font-display text-lg text-[#ffd27c] sm:text-2xl">{t('Lyrics need realignment before karaoke display.')}</p><p className="mt-2 text-sm text-mute">{t('Text changed the word timing. Existing line times were preserved, but no replacement timestamps were invented. Review the transcript in AI Studio.')}</p><Link className={`${secondary} mt-4`} to="/studio">{t('Review transcript')}</Link></div> : confirmedLyrics.length === 0 ? <p className="my-12 font-display text-lg text-[#a0aac5] sm:text-2xl">{t('No timestamped lyrics yet. Process the uploaded audio track to generate lyrics.')}</p> : <>
              <p className="font-display text-lg text-[#a0aac5] sm:text-2xl">{confirmedLyrics[(line + confirmedLyrics.length - 1) % confirmedLyrics.length]?.text}</p>
              <p className="my-5 font-display text-[clamp(1.9rem,4.2vw,5rem)] leading-tight font-bold text-laser [text-shadow:0_0_24px_#00e5ff70]">{confirmedLyrics[line]?.words.length
                ? confirmedLyrics[line].words.map((word, i) => <span key={i} className={position >= word.startTime && position < word.endTime ? 'text-[#9bf8ff] underline decoration-laser decoration-2 underline-offset-8' : ''}>{i > 0 ? ' ' : ''}{word.text}</span>)
                : confirmedLyrics[line]?.text.split(' ').map((word, i, words) => <span key={i} className={i < Math.ceil(fraction * words.length) ? 'text-[#9bf8ff] underline decoration-laser decoration-2 underline-offset-8' : ''}>{word}{i < words.length - 1 ? ' ' : ''}</span>)}</p>
              <p className="font-display text-xl text-[#dce6ff] sm:text-3xl">{confirmedLyrics[(line + 1) % confirmedLyrics.length]?.text}</p>
            </>}
          </div>
          {!immersive && <aside className={`${panel} bg-[#10162a]/90 px-4 pt-3 pb-1`} aria-label={t('Stage audio controls')}><h2 className="mb-1 flex items-center gap-2 font-display font-bold"><SlidersHorizontal size={17} className="text-laser" /> {t('Stage Mix')}</h2><MixSliders compact /></aside>}
        </div>
        <div className="mx-auto mt-2 w-full max-w-[520px]"><Transport /><Timeline /></div>
      </>}
    </motion.section>
    {!immersive && <KaraokeQueue onChooseSong={() => setPickerOpen(true)} />}
    </div>
    <AnimatePresence>{pickerOpen && <SongSelectionPanel close={closePicker} />}</AnimatePresence>
  </div>
}

function Mixer() {
  const { mix, setMix, song, playing, volume, setVolume } = useStudio()
  const { t } = useLocale()
  return <>
    <PageTitle tag="SIGNAL LAB" title="Audio Control Center" detail="Mix processed instrumental and vocal tracks, then adjust pitch, tempo, echo, and reverb during playback. YouTube uses its own player controls.">
      <button className={secondary} onClick={() => { setMix(defaults); setVolume(72) }}><Repeat2 size={17} /> {t('Reset mix')}</button>
    </PageTitle>
    <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_minmax(0,390px)]">
      <section className={`${panel} min-w-0 bg-[radial-gradient(ellipse_at_50%_70%,#251f46,transparent_73%)] p-4 sm:p-6`}>
        <h2 className="flex items-center gap-2 font-display text-xl font-bold"><AudioLines size={20} className="text-laser" /> {t('Spatial Equalizer')}</h2>
        <div className="mt-4 overflow-hidden rounded-xl border border-edge bg-[repeating-linear-gradient(to_top,#161e38_0px,#161e38_1px,transparent_1px,transparent_24px)] px-4 [perspective:500px]"><Wave signal className="h-52! [transform:rotateX(17deg)]" count={58} live={playing} /></div>
        <p className="mt-2 text-sm text-mute">{t('Live audio spectrum')} · {song.title}</p>
        <label className="mt-5 block text-sm"><span className="flex justify-between">{t('Master Volume')} <span className="text-laser">{volume}%</span></span><input type="range" min={0} max={100} value={volume} onChange={e => setVolume(Number(e.target.value))} className="h-11 w-full" /></label>
        <Transport />
      </section>
      <section className={`${panel} p-4 sm:p-6`}><h2 className="mb-4 flex items-center gap-2 font-display text-xl font-bold"><SlidersHorizontal size={20} className="text-laser" /> Stem Mixer & Effects</h2><MixSliders /></section>
    </div>
  </>
}

function Settings() {
  const { effects, setEffects } = useStudio()
  const { locale, setLocale, t } = useLocale()
  return <>
    <PageTitle tag="STUDIO PREFERENCES" title="Settings" detail="Ambient motion is a local visual preference. Songs, favorites, playlists, and processing jobs are stored by the studio API." />
    <div className={`${panel} max-w-2xl divide-y divide-edge p-5`}>
      <label className="flex min-h-11 cursor-pointer items-center justify-between gap-4 pb-4"><span><strong className="flex items-center gap-2"><Sparkles size={17} className="text-laser" /> {t('Ambient motion')}</strong><span className="mt-1 block text-sm text-mute">{t('Enable moving particles, signal bars, and interactive card depth.')}</span></span><input type="checkbox" className="size-5 shrink-0 accent-laser" checked={effects} onChange={e => setEffects(e.target.checked)} /></label>
      <fieldset className="flex flex-wrap items-center justify-between gap-4 pt-4">
        <legend className="sr-only">{t('Interface language')}</legend>
        <span className="text-sm font-semibold">{t('Interface language')}</span>
        <div className="flex gap-2" role="group" aria-label={t('Interface language')}>
          {(['en', 'vi'] as const).map(language => <button key={language} type="button" aria-pressed={locale === language} className={locale === language ? primary : secondary} onClick={() => setLocale(language)}>{t(language === 'en' ? 'English' : 'Vietnamese')}</button>)}
        </div>
      </fieldset>
    </div>
  </>
}

function EmptyRoute() {
  return null
}

const router = createBrowserRouter([{ Component: Shell, children: [
  { index: true, Component: Dashboard }, { path: 'explore', Component: Explorer }, { path: 'studio', Component: ProcessingStudio },
  { path: 'preview', Component: Preview }, { path: 'karaoke', Component: EmptyRoute }, { path: 'library', Component: Library }, { path: 'playlists/:id?', Component: Playlists },
  { path: 'mixer', Component: Mixer }, { path: 'settings', Component: Settings },
  { path: '*', Component: () => <PageTitle tag="404" title="Signal lost" detail="This studio route doesn’t exist."><Link className={primary} to="/"><Headphones size={17} /> Back to Home</Link></PageTitle> },
] }])

export default function App() {
  return <LocaleProvider><RouterProvider router={router} /></LocaleProvider>
}
