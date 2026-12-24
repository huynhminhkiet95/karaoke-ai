import { createContext, useCallback, useContext, useEffect, useRef, useState, type CSSProperties, type FormEvent, type ReactNode } from 'react'
import { createBrowserRouter, Link, NavLink, Outlet, RouterProvider, useLocation, useNavigate, useParams } from 'react-router'
import { motion, useReducedMotion } from 'motion/react'
import { Activity, ArrowDownUp, ArrowUpRight, AudioLines, Check, CheckCircle2, ChevronRight, Clapperboard as Youtube, Disc3, Headphones, Heart, History, House, LibraryBig, ListMusic, Maximize, Menu, Mic2, Minimize, Music2, Pause, Play, Plus, Repeat2, Search, Settings2, Shuffle, SkipBack, SkipForward, SlidersHorizontal, Sparkles, Trash2, Volume2, VolumeX, X } from 'lucide-react'
import { AudioMixer, defaults, lyricAt, mixerControls, parseYoutube, stages, time, type Job, type Lyric, type Mix, type MixKey, type Playlist, type Song } from './studio/service'
import { lyricsService } from './services/api/lyricsService'
import { mapJob, mapPlaylist, mapSong } from './services/api/mappers'
import { playlistService } from './services/api/playlistService'
import { processingService } from './services/api/processingService'
import { songService } from './services/api/songService'
import { youtubeService } from './services/api/youtubeService'
import { ProcessingHubClient } from './services/signalr/processingHub'
import type { ProcessingEvent } from './types/api'

const panel = 'rounded-2xl border border-edge bg-glass/80'
const primary = 'inline-flex min-h-11 shrink-0 items-center justify-center gap-2 rounded-lg bg-laser px-4 font-semibold text-space transition hover:bg-[#87f3ff]'
const secondary = 'inline-flex min-h-11 items-center justify-center gap-2 rounded-lg border border-edge bg-[#141a2e] px-4 font-medium text-[#e3ebfc] transition hover:border-laser/50 hover:text-laser'
const iconButton = 'inline-flex size-11 shrink-0 items-center justify-center rounded-lg text-mute transition hover:bg-white/5 hover:text-laser'
const field = 'min-h-11 min-w-0 rounded-lg border border-edge bg-[#101526] px-3 text-sm text-white placeholder:text-mute'
const nav = [
  { section: 'WORKSPACE', links: [{ to: '/', label: 'Home', icon: House }, { to: '/explore', label: 'Explore', icon: Youtube }, { to: '/library', label: 'My Library', icon: LibraryBig }, { to: '/playlists', label: 'Playlists', icon: ListMusic }] },
  { section: 'STUDIO', links: [{ to: '/studio', label: 'AI Studio', icon: Sparkles }, { to: '/karaoke', label: 'Karaoke Player', icon: Mic2 }, { to: '/mixer', label: 'Audio Control', icon: SlidersHorizontal }] },
]

function useStudioState() {
  const [songs, setSongs] = useState<Song[]>([])
  const [lists, setLists] = useState<Playlist[]>([])
  const [favorites, setFavorites] = useState<string[]>([])
  const [recent, setRecent] = useState<string[]>([])
  const [jobs, setJobs] = useState<Job[]>([])
  const [songId, setSongId] = useState('')
  const [position, setPosition] = useState(0)
  const [playing, setPlaying] = useState(false)
  const [volume, setVolume] = useState(72)
  const [mix, setMix] = useState<Mix>(defaults)
  const [query, setQuery] = useState('')
  const [lyrics, setLyrics] = useState<Lyric[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [repeat, setRepeat] = useState(false)
  const [shuffle, setShuffle] = useState(false)
  const [effects, setEffects] = useState(true)
  const [immersive, setImmersive] = useState(false)
  const audio = useRef(new AudioMixer())
  const instrumentalElement = useRef<HTMLAudioElement>(null)
  const vocalElement = useRef<HTMLAudioElement>(null)
  const clock = useRef(position)
  const request = useRef(0)
  const emptySong: Song = { id: '', title: 'No songs uploaded', artist: '', duration: 0, art: 0, genre: '', status: 'Uploaded', sourceType: 'Upload', isFavorite: false, tracks: [] }
  const song = songs.find(item => item.id === songId) ?? songs[0] ?? emptySong
  const activeJob = jobs.find(job => job.status === 'Processing')
    ?? [...jobs].reverse().find(job => job.status === 'Queued')
  const processing = !!activeJob

  function seek(value: number) {
    clock.current = value
    setPosition(value)
    audio.current.seek(value)
  }
  async function play(target = song) {
    const invocation = ++request.current
    if (target.videoId) return
    try {
      await audio.current.start(target, mix, volume, clock.current, instrumentalElement.current, vocalElement.current)
      if (invocation !== request.current) return
      setPlaying(true)
      setError('')
      setRecent(ids => [target.id, ...ids.filter(id => id !== target.id)])
      void songService.recordPlay(target.id).catch(reason => {
        setError(reason instanceof Error ? reason.message : 'The recent-play history could not be saved.')
      })
    } catch (reason) {
      setPlaying(false)
      setError(reason instanceof Error ? reason.message : 'Audio playback could not be started.')
    }
  }
  function pause() {
    request.current++
    setPlaying(false)
    audio.current.silence()
  }
  function select(target: Song, autoplay = true) {
    pause()
    if (target.id !== song.id || clock.current >= target.duration) seek(0)
    setSongId(target.id)
    setRecent(ids => [target.id, ...ids.filter(id => id !== target.id)])
    if (autoplay) void play(target)
  }
  function toggle() {
    if (playing) pause()
    else {
      if (clock.current >= song.duration) seek(0)
      void play()
    }
  }
  function skip(direction: number) {
    const tracks = songs.filter(item => !item.videoId && item.tracks.length > 0)
    if (tracks.length === 0) return
    const index = tracks.findIndex(s => song.id === s.id)
    const delta = shuffle && tracks.length > 1 ? 1 + Math.floor(Math.random() * (tracks.length - 1)) : direction
    select(tracks[(index + delta + tracks.length) % tracks.length], playing)
  }
  const refresh = useCallback(async () => {
    setLoading(true)
    try {
      const [songPage, playlists, recentJobs, recentSongs] = await Promise.all([
        songService.list('', 0, 100),
        playlistService.list(),
        processingService.list(100),
        songService.recent(100),
      ])
      const nextSongs = songPage.items.map(mapSong)
      setSongs(nextSongs)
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
  useEffect(() => { audio.current.configure(mix, volume) }, [mix, volume])
  useEffect(() => {
    if (!song.id) {
      setLyrics([])
      return
    }
    const controller = new AbortController()
    lyricsService.list(song.id).then(setLyrics).catch(reason => {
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
    const current = instrumentalElement.current?.currentTime ?? 0
    clock.current = current
    setPosition(current)
  }
  function onLoadedMetadata() {
    const duration = instrumentalElement.current?.duration
    if (!song.id || !duration || !Number.isFinite(duration)) return
    setSongs(items => items.map(item => item.id === song.id ? { ...item, duration } : item))
  }
  function onEnded() {
    if (repeat) {
      seek(0)
      void play(song)
    } else {
      setPosition(song.duration)
      clock.current = song.duration
      pause()
    }
  }
  return {
    songs, setSongs, lists, setLists, favorites, favorite, deleteSong, recent, jobs, activeJob, processing,
    enqueue, cancelJob, song, select, position, seek, playing, toggle, skip, volume, setVolume,
    mix, setMix, query, setQuery, repeat, setRepeat, shuffle, setShuffle, effects, setEffects,
    immersive, setImmersive, audio, instrumentalElement, vocalElement, lyrics, setLyrics,
    loading, error, setError, refresh, onTimeUpdate, onLoadedMetadata, onEnded,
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

function Sidebar({ close }: { close: () => void }) {
  const { loading, error } = useStudio()
  return <div className="flex h-full flex-col px-4 pt-6 pb-4">
    <Link to="/" onClick={close} className="mb-9 flex items-center gap-3 px-2">
      <span className="grid size-11 shrink-0 place-items-center rounded-xl border border-laser/40 bg-[#102a3c] text-laser shadow-[0_0_24px_#00e5ff25]"><AudioLines size={24} /></span>
      <span><strong className="block font-display text-lg leading-none font-bold tracking-[.06em]">AI KARAOKE</strong><span className="mt-1 block font-display text-xs font-semibold tracking-[.24em] text-laser">STUDIO 2050</span></span>
    </Link>
    {nav.map(group => <nav key={group.section} aria-label={group.section} className="mb-5">
      <p className="mb-2 px-3 text-xs font-semibold tracking-[.16em] text-mute">{group.section}</p>
      {group.links.map(({ to, label, icon: Icon }) => <NavLink end={to === '/'} key={to} to={to} onClick={close} className={({ isActive }) => `mb-1 flex min-h-11 items-center gap-3 rounded-lg border px-3 text-sm font-medium ${isActive ? 'border-laser/25 bg-laser/10 text-laser shadow-[inset_2px_0_0_#00e5ff]' : 'border-transparent text-mute hover:bg-white/5 hover:text-white'}`}><Icon size={18} />{label}</NavLink>)}
    </nav>)}
    <div className="mt-auto">
      <NavLink to="/settings" onClick={close} className={({ isActive }) => `flex min-h-11 items-center gap-3 rounded-lg px-3 text-sm ${isActive ? 'bg-laser/10 text-laser' : 'text-mute hover:text-laser'}`}><Settings2 size={18} /> Settings</NavLink>
      <div className="mt-3 rounded-xl border border-edge bg-[#0d1424] p-3"><div className="flex items-center gap-2 text-sm font-semibold"><span className={`size-2 rounded-full ${loading ? 'bg-[#ffd166]' : error ? 'bg-[#ff82a4]' : 'bg-[#63f3b2]'}`} />{loading ? 'Connecting API' : error ? 'API needs attention' : 'API connected'}</div><p className="mt-1 pl-4 text-xs text-mute">LOCAL STUDIO</p></div>
    </div>
  </div>
}

function Shell() {
  const value = useStudioState()
  const { immersive } = value
  const [open, setOpen] = useState(false)
  const navigate = useNavigate()
  const drawer = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const node = drawer.current
    if (open && !node?.open) node?.showModal()
    if (!open && node?.open) node.close()
  }, [open])
  return <Studio.Provider value={value}>
    <div className="min-h-screen">
      {!immersive && <>
        <aside className="fixed inset-y-0 left-0 z-20 hidden w-[220px] overflow-auto border-r border-edge/80 bg-[#090d19] pb-[111px] lg:block"><Sidebar close={() => {}} /></aside>
        <dialog ref={drawer} onClose={() => setOpen(false)} className="fixed inset-y-0 left-0 m-0 h-dvh max-h-none w-[min(84vw,280px)] bg-[#090d19] text-white backdrop:bg-black/70 lg:hidden">
          <button className={`${iconButton} absolute top-0 right-0`} aria-label="Close navigation" onClick={() => setOpen(false)}><X size={18} /></button><Sidebar close={() => setOpen(false)} />
        </dialog>
      </>}
      <div className={immersive ? '' : 'lg:ml-[220px]'}>
        {!immersive && <header className="flex min-h-[69px] items-center justify-between gap-3 border-b border-edge/80 bg-[#090d19] px-4 sm:px-7 xl:px-8">
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <button className={`${iconButton} -ml-2 lg:hidden`} aria-label="Open navigation" aria-expanded={open} onClick={() => setOpen(true)}><Menu size={22} /></button>
            <form className="flex w-full max-w-[430px] items-center gap-2 rounded-lg border border-edge bg-[#0e1424] px-3 text-mute focus-within:ring-2 focus-within:ring-laser" onSubmit={e => { e.preventDefault(); navigate('/library') }}>
              <Search size={18} className="shrink-0" /><input aria-label="Search songs or artists" placeholder="Search songs, artists, playlists..." className="min-h-11 min-w-0 flex-1 text-sm text-white outline-none placeholder:text-mute focus-visible:outline-none!" value={value.query} onChange={e => value.setQuery(e.target.value)} />
              {value.query ? <button className="grid size-11 shrink-0 place-items-center" type="button" aria-label="Clear search" onClick={() => value.setQuery('')}><X size={16} /></button> : <span aria-hidden className="hidden rounded border border-edge px-1.5 text-xs sm:inline">↵</span>}
            </form>
          </div>
          <div className="flex items-center gap-3 sm:gap-4">
            <span className="hidden items-center gap-2 rounded-full border border-[#24463f] bg-[#103029] px-3 py-1.5 text-xs font-semibold tracking-wider text-[#82f2c3] md:flex"><span className="size-1.5 rounded-full bg-current" />{value.loading ? 'CONNECTING' : value.error ? 'API ERROR' : 'API CONNECTED'}</span>
            <Link to="/settings" aria-label="Studio settings" className="grid size-11 shrink-0 place-items-center rounded-full border border-[#514385] bg-[radial-gradient(circle_at_top_left,#394b80,#241739)] text-sm font-semibold text-[#ebdcff]">ST</Link>
          </div>
        </header>}
        <audio ref={value.instrumentalElement} className="hidden" preload="none" onTimeUpdate={value.onTimeUpdate} onLoadedMetadata={value.onLoadedMetadata} onEnded={value.onEnded} />
        <audio ref={value.vocalElement} className="hidden" preload="none" />
        {!immersive && value.error && <p role="alert" className="mx-4 mt-3 rounded-lg border border-[#6d3048] bg-[#351526] px-3 py-2 text-sm text-[#ffb3c8] sm:mx-7 xl:mx-8">{value.error}</p>}
        {!immersive && value.loading && <p role="status" className="mx-4 mt-3 text-xs text-mute sm:mx-7 xl:mx-8">Loading studio data…</p>}
        <main className={immersive ? '' : 'mx-auto max-w-[1840px] px-4 pt-5 pb-[135px] sm:px-7 xl:px-8'}><Outlet /></main>
      </div>
      {!immersive && <MiniPlayer />}
    </div>
  </Studio.Provider>
}

function SectionTitle({ icon: Icon, title, to, label = 'View all' }: { icon: typeof Music2; title: string; to?: string; label?: string }) {
  return <div className="mb-2.5 flex min-h-10 items-center justify-between gap-2">
    <h2 className="flex items-center gap-2.5 font-display text-xl font-bold tracking-tight"><Icon size={19} className="shrink-0 text-laser" />{title}</h2>
    {to && <Link className="inline-flex min-h-11 shrink-0 items-center gap-1 text-sm font-medium text-laser hover:underline" to={to}>{label}<ChevronRight size={15} /></Link>}
  </div>
}

function Status({ status }: { status: Song['status'] }) {
  const failed = status === 'Failed'
  const ready = status === 'Ready'
  const active = status === 'In queue' || status === 'Queued' || status === 'Processing'
  const label = status === 'In queue' ? 'Processing' : status
  return <span className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-1 text-xs font-medium whitespace-nowrap ${ready ? 'border-[#234b42] bg-[#102d29] text-[#83f2c2]' : failed ? 'border-[#6d3048] bg-[#351526] text-[#ff9dbc]' : active ? 'border-[#4b386a] bg-[#281e3e] text-[#cfb8ff]' : 'border-edge bg-[#1b2540] text-[#accfff]'}`}><span className="size-1.5 rounded-full bg-current" />{label}</span>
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
  const progress = activeJob?.progress ?? 0
  const normalizedStep = activeJob?.currentStep.toLowerCase()
  const stage = activeJob
    ? Math.max(0, stages.findIndex(label => label.toLowerCase() === normalizedStep))
    : -1
  return <div className={`${panel} overflow-hidden`}>
    <div className="border-b border-edge p-4">
      <div className="flex items-center justify-between gap-2"><span className="truncate text-sm font-semibold">{songs.find(s => s.id === activeJob?.songId)?.title ?? 'No active job'}</span><span className="rounded-full border border-[#49356c] bg-[#241938] px-2 py-1 text-xs font-semibold text-[#d9c8ff]">{activeJob?.status ?? 'IDLE'}</span></div>
      <Wave className="my-2 h-11! px-1" count={44} live={!!activeJob} />
      <div className="mb-2 flex items-center justify-between text-sm"><span className="text-mute">{activeJob?.currentStep ?? 'Waiting for an audio upload'}</span><strong className="font-display text-laser">{progress}%</strong></div>
      <progress aria-label="Processing progress" value={progress} max={100} className="block h-1.5 w-full overflow-hidden rounded bg-[#202741] [&::-moz-progress-bar]:bg-laser [&::-webkit-progress-bar]:bg-[#202741] [&::-webkit-progress-value]:bg-linear-to-r [&::-webkit-progress-value]:from-laser [&::-webkit-progress-value]:to-violetbeam" />
      {!processing && !activeJob && <p className="mt-2 text-xs text-mute">No audio processing is running.</p>}
    </div>
    <ol className="space-y-2.5 px-4 py-3.5">
      {stages.map((label, i) => <li key={label} className={`flex items-center gap-2 text-sm ${i === stage && activeJob ? 'font-semibold text-laser' : 'text-mute'}`}>
        {activeJob && i < stage ? <CheckCircle2 size={15} className="shrink-0 text-[#75e9b9]" /> : i === stage && activeJob ? <Activity size={15} className="shrink-0" /> : <span className="mx-0.5 size-[11px] shrink-0 rounded-full border border-[#69789c]" />}
        <span>{label}</span>
      </li>)}
    </ol>
  </div>
}

function Dashboard() {
  const { songs, lists, recent, query, effects } = useStudio()
  const recentSongs = recent.map(id => songs.find(s => s.id === id)!).filter(Boolean)
  return <>
    <section className="relative isolate flex min-h-[292px] items-center overflow-hidden rounded-2xl border border-[#273356] bg-[#080e1d] px-5 py-6 sm:px-9 xl:px-10">
      <div className="absolute inset-0 -z-20 bg-[radial-gradient(ellipse_at_74%_50%,#243569,transparent_54%)]" />
      <img src="/art/orb.webp" alt="" onError={e => { e.currentTarget.hidden = true }} className="absolute inset-0 -z-10 size-full object-cover object-[66%_50%] sm:object-contain sm:object-right" />
      <div className="absolute inset-0 -z-10 bg-linear-to-r from-[#080f20] via-[#080f20]/60 to-transparent sm:via-[#080f20]/16" />
      {effects && <div aria-hidden className="pointer-events-none absolute inset-0 -z-10">{Array.from({ length: 19 }, (_, i) => <i key={i} style={{ left: `${43 + (i * 17) % 55}%`, top: `${12 + (i * 23) % 77}%`, animationDelay: `${i * -.3}s` }} className="absolute size-0.5 animate-[drift_4s_ease-in-out_infinite] rounded-full bg-[#8bdfff] shadow-[0_0_7px_#00e5ff]" />)}</div>}
      <div>
        <div className="mb-3 inline-flex items-center gap-2 rounded-full border border-laser/30 bg-[#0d263b] px-3 py-1.5 text-xs font-semibold tracking-[.14em] text-laser"><span className="size-1.5 rounded-full bg-current shadow-[0_0_8px_currentColor]" /> THE FUTURE OF KARAOKE</div>
        <h1 className="font-display text-[clamp(2.55rem,4.1vw,5rem)] leading-[.99] font-bold tracking-[-.055em]">AI Karaoke<br /><span className="bg-linear-to-r from-[#40efff] via-[#739dff] to-[#b68dff] bg-clip-text text-transparent">Studio 2050</span></h1>
        <p className="mt-3 max-w-[440px] text-sm leading-6 text-[#bac8e0] sm:text-base">Your stage, reimagined. Transform tracks into immersive karaoke and sing beyond the ordinary.</p>
        <div className="mt-5 flex flex-wrap gap-2.5 text-sm"><Link to="/studio" className={`${primary} shadow-[0_0_23px_#00e5ff25]`}><Sparkles size={16} /> Launch AI Studio <ArrowUpRight size={16} /></Link><Link to="/explore" className={`${secondary} bg-[#111930]/85`}><Search size={16} /> Explore Music</Link></div>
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
          <Link to="/karaoke" className="flex min-h-[68px] items-center gap-3 rounded-xl hover:text-laser"><span className="grid size-10 shrink-0 place-items-center rounded-lg border border-violetbeam/35 bg-violetbeam/15 text-violetbeam"><Mic2 size={19} /></span><span className="min-w-0 flex-1"><strong className="block font-display text-base">Karaoke Mode</strong><span className="block text-sm text-mute">Step into the soundstage</span></span><ArrowUpRight size={18} className="shrink-0 text-violetbeam" /></Link>
        </section>
        <section className="pt-1"><SectionTitle icon={CheckCircle2} title="Recently Processed" /><JobHistory compact /></section>
        <section className="pt-1"><SectionTitle icon={Heart} title="Favorite Collections" to="/library?view=favorites" label="Open" /><p className="text-sm text-mute">Revisit the tracks you’ve marked as favorites.</p></section>
      </div>
    </div>
  </>
}

function PageTitle({ tag, title, detail, children }: { tag: string; title: string; detail: string; children?: ReactNode }) {
  return <div className="mb-6 flex flex-wrap items-end justify-between gap-4 pt-4">
    <div><p className="mb-2 text-xs font-semibold tracking-[.21em] text-laser">{tag}</p><h1 className="font-display text-4xl font-bold tracking-tight sm:text-5xl">{title}</h1><p className="mt-2 text-sm leading-6 text-mute sm:text-base">{detail}</p></div>{children}
  </div>
}

function Explorer() {
  const { songs, refresh, enqueue, setError: setStudioError } = useStudio()
  const navigate = useNavigate()
  const [input, setInput] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [audioFile, setAudioFile] = useState<File | null>(null)
  const [processing, setProcessing] = useState(false)
  const [video, setVideo] = useState<{ id: string; title: string; artist: string }>()
  const [loading, setLoading] = useState(false)
  const [embed, setEmbed] = useState(false)
  const request = useRef<AbortController | null>(null)
  useEffect(() => () => request.current?.abort(), [])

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
  async function add() {
    if (!video || songs.some(s => s.videoId === video.id)) return
    try {
      await songService.addYouTube(`https://www.youtube.com/watch?v=${video.id}`)
      await refresh()
      setNotice('YouTube link added to your library.')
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
      <form onSubmit={submit} className="max-w-4xl">
        <label htmlFor="youtube-url" className="mb-2 flex items-center gap-2 text-sm font-medium"><Youtube size={19} className="text-[#ff83ba]" /> YouTube video URL</label>
        <div className="flex flex-col gap-2 sm:flex-row"><input id="youtube-url" value={input} onChange={e => setInput(e.target.value)} placeholder="https://www.youtube.com/watch?v=…" className={`${field} min-h-13 flex-1 border-laser/40`} aria-describedby={error ? 'url-error' : undefined} aria-invalid={!!error} /><button className={primary} type="submit"><Search size={17} /> Preview video</button></div>
        {error && <p id="url-error" role="alert" className="mt-3 text-sm text-[#ff9dbc]">{error}</p>}
      </form>
      {loading && <div role="status" className="mt-5 text-sm text-mute"><Wave count={14} className="w-28" /> Looking up video details…</div>}
    </div>
    {video && <div className={`${panel} mt-5 grid gap-5 p-4 md:grid-cols-[minmax(0,430px)_minmax(0,1fr)] sm:p-6`}>
      <div className="relative aspect-video overflow-hidden rounded-xl">{embed ? <iframe title={`YouTube preview: ${video.title}`} src={`https://www.youtube-nocookie.com/embed/${video.id}?autoplay=1`} className="size-full" allow="autoplay; encrypted-media; picture-in-picture" allowFullScreen /> : <button onClick={() => setEmbed(true)} className="relative size-full" aria-label={`Play YouTube preview: ${video.title}`}><Art url={`https://i.ytimg.com/vi/${video.id}/hqdefault.jpg`} art={7} className="size-full" /><span className="absolute top-1/2 left-1/2 grid size-14 -translate-1/2 place-items-center rounded-full bg-laser text-space"><Play size={22} fill="currentColor" /></span></button>}</div>
      <div className="min-w-0 self-center"><Status status="Preview" /><h2 className="mt-3 font-display text-2xl font-bold break-words">{video.title}</h2><p className="mt-1 text-sm text-mute">{video.artist} · Duration shown in the YouTube player</p><div className="mt-4 flex flex-wrap gap-2"><button className={primary} onClick={add} disabled={songs.some(s => s.videoId === video.id)}><Plus size={17} />{songs.some(s => s.videoId === video.id) ? 'In Library' : 'Add to Library'}</button><a className={secondary} href={`https://www.youtube.com/watch?v=${video.id}`} target="_blank" rel="noreferrer">Open on YouTube <ArrowUpRight size={15} /></a></div>
        <form onSubmit={createKaraoke} className="mt-5 border-t border-edge pt-4">
          <p className="text-sm leading-6 text-mute">To create karaoke, upload audio you own or are authorized to process. The YouTube video is used only for metadata and preview; the uploaded audio is what AI separates and transcribes.</p>
          <label className="mt-3 flex flex-col gap-1 text-sm text-mute">Authorized audio file<input type="file" accept=".wav,.mp3,.flac,.m4a,.aac,.ogg,.webm,audio/*" onChange={e => setAudioFile(e.target.files?.[0] ?? null)} className={`${field} max-w-full`} /></label>
          <button className={`${primary} mt-3`} type="submit" disabled={!audioFile || processing}><Sparkles size={17} />{processing ? 'Uploading and queuing…' : 'Create karaoke from audio'}</button>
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

function ProcessingStudio() {
  const { activeJob, songs, enqueue, cancelJob, processing, refresh, setError } = useStudio()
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
        <div className="flex items-center gap-2 text-sm font-semibold text-violetbeam"><AudioLines size={18} /> AUDIO PROCESSING</div>
        <Wave count={67} className="my-7 h-32!" live={processing} />
        {activeJob ? <button onClick={() => void cancelJob(activeJob.id)} className={`${secondary} self-start`}><X size={17} /> Cancel processing</button> :
          <form onSubmit={startProcessing} className="flex flex-wrap items-end gap-2">
            <label className="flex min-w-0 flex-col gap-1 text-sm text-mute">Uploaded audio<select value={selected} onChange={e => setSelected(e.target.value)} className={field}><option value="">Choose an uploaded song</option>{uploadedSongs.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}</select></label>
            <label className="flex min-w-0 flex-col gap-1 text-sm text-mute">Or choose an audio file<input type="file" accept=".wav,.mp3,.flac,.m4a,.aac,.ogg,.webm,audio/*" onChange={e => setFile(e.target.files?.[0] ?? null)} className={`${field} max-w-full`} /></label>
            <button className={primary} type="submit" disabled={uploading || (!selected && !file)}><Sparkles size={17} />{uploading ? 'Uploading…' : 'Run AI processing'}</button>
          </form>}
      </section>
      <ProcessingCard />
    </div>
    <section className="mt-6"><SectionTitle icon={History} title="Processing History" /><JobHistory /></section>
  </>
}

function Library() {
  const { songs, favorites, recent, query, setQuery, select, effects, favorite, deleteSong, song: current, playing, toggle, lists } = useStudio()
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
      {[['all', 'All songs'], ['favorites', 'Favorites'], ['recent', 'Recent'], ['playlists', 'Playlists']].map(([key, label]) => <Link key={key} aria-current={key === view ? 'page' : undefined} to={`${pathname}?view=${key}`} className={key === view ? primary : secondary}>{label}</Link>)}
    </div>
    {view === 'playlists' ? <div className="grid grid-cols-2 gap-4 md:grid-cols-4">{lists.filter(l => l.title.toLowerCase().includes(query.toLowerCase())).map(l => <ListCard key={l.id} list={l} />)}</div> : <>
      <div className="mb-4 flex flex-wrap gap-3">
        <label className="flex min-w-0 flex-col gap-1 text-sm text-mute">Search library<input className={field} value={query} onChange={e => setQuery(e.target.value)} placeholder="Track or artist" /></label>
        <label className="flex flex-col gap-1 text-sm text-mute">Processing status<select className={field} value={status} onChange={e => setStatus(e.target.value)}><option value="all">All statuses</option><option>Ready</option><option value="In queue">Processing</option><option>Uploaded</option><option>Failed</option><option>Preview</option></select></label>
        <label className="flex flex-col gap-1 text-sm text-mute"><span className="flex items-center gap-1"><ArrowDownUp size={13} /> Sort</span><select className={field} value={sort} onChange={e => setSort(e.target.value)}><option value="default">Default order</option><option value="title">Title A–Z</option><option value="duration">Longest first</option></select></label>
      </div>
      <p className="mb-3 text-sm text-mute">{entries.length} {entries.length === 1 ? 'track' : 'tracks'}</p>
      {entries.length === 0 && <p className={`${panel} p-5 text-sm text-mute`}>No tracks found. Try another search or filter.</p>}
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
      <div className="flex flex-wrap gap-2">{list && <Link className={secondary} to="/playlists">All playlists</Link>}<button className={primary} onClick={() => open(!!list)}><Plus size={17} />{list ? 'Edit playlist' : 'New playlist'}</button></div>
    </PageTitle>
    {list ? <SongRows songs={withQuery(songs.filter(s => list.songs.includes(s.id)), query)} /> :
      <div className="grid grid-cols-2 gap-4 md:grid-cols-3 xl:grid-cols-4">{lists.filter(l => `${l.title} ${l.description}`.toLowerCase().includes(query.trim().toLowerCase())).map(l => <ListCard key={l.id} list={l} />)}</div>}
    <dialog ref={dialog} aria-labelledby="playlist-dialog-title" onClose={() => openedBy.current?.focus()} className={`${panel} fixed inset-0 m-auto max-h-[85dvh] w-[min(92vw,480px)] overflow-auto p-5 text-white backdrop:bg-[#02040c]/85`}>
      <form onSubmit={save}>
        <div className="flex items-center justify-between"><h2 id="playlist-dialog-title" className="font-display text-2xl font-bold">{list ? 'Edit playlist' : 'New playlist'}</h2><button type="button" aria-label="Close playlist editor" onClick={() => dialog.current?.close()} className={iconButton}><X size={19} /></button></div>
        <label className="mt-3 flex flex-col gap-1 text-sm">Playlist name<input autoFocus className={field} value={name} maxLength={60} required onChange={e => setName(e.target.value)} /></label>
        <fieldset className="mt-4"><legend className="text-sm text-mute">Include tracks</legend>{songs.map(s => <label key={s.id} className="flex min-h-11 cursor-pointer items-center gap-3 border-b border-edge text-sm"><input className="size-4 accent-laser" type="checkbox" checked={selected.includes(s.id)} onChange={() => setSelected(ids => ids.includes(s.id) ? ids.filter(i => i !== s.id) : [...ids, s.id])} /><span>{s.title}</span></label>)}</fieldset>
        <div className="mt-5 flex flex-wrap justify-between gap-2">{list && <button type="button" className={`${secondary} text-[#ffa3bf]`} onClick={() => void deletePlaylist()}>Delete playlist</button>}<button type="submit" className={`${primary} ml-auto`} disabled={!name.trim()}><Check size={17} /> Save playlist</button></div>
      </form>
    </dialog>
  </>
}

function MixSliders({ compact = false }: { compact?: boolean }) {
  const { mix, setMix } = useStudio()
  const update = (key: MixKey, value: number) => setMix(previous => ({ ...previous, [key]: value }))
  return <div className={compact ? 'grid gap-1' : 'grid gap-3 sm:grid-cols-2'}>{mixerControls.map(c => <label key={c.key} className={`${compact ? 'py-1' : 'rounded-xl border border-edge bg-[#10162a] px-4 py-3'} block text-sm`}>
    <span className="flex items-center justify-between gap-2"><span>{c.label}</span><span className="whitespace-nowrap font-display text-laser">{mix[c.key]}{c.unit}</span></span>
    <input type="range" min={c.min} max={c.max} step={1} value={mix[c.key]} onChange={e => update(c.key, Number(e.target.value))} className="block h-11 w-full cursor-pointer" />
  </label>)}</div>
}

function Transport({ compact = false }: { compact?: boolean }) {
  const { song, repeat, setRepeat, shuffle, setShuffle, skip, toggle, playing } = useStudio()
  if (song.videoId) return <Link className={secondary} to="/karaoke"><Youtube size={17} /> Open video preview</Link>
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
  if (!song.duration) return null
  return <div className="flex min-w-0 items-center gap-2 font-display text-xs text-mute">
    <span className="w-8 shrink-0 text-right tabular-nums">{time(position)}</span><div className="relative flex min-w-0 flex-1 items-center" style={{ '--fill': `${100 * position / song.duration}%` } as CSSProperties}>
      <div aria-hidden className="pointer-events-none absolute inset-x-0 h-1 rounded-full bg-[linear-gradient(to_right,#00e5ff_var(--fill),#283550_var(--fill))]" />
      <input aria-label="Playback position" aria-valuetext={`${time(position)} of ${time(song.duration)}`} type="range" min={0} max={song.duration} step={.1} className={`relative w-full min-w-0 cursor-pointer appearance-none bg-transparent [&::-moz-range-thumb]:size-3 [&::-moz-range-thumb]:rounded-full [&::-moz-range-thumb]:border-0 [&::-moz-range-thumb]:bg-laser [&::-webkit-slider-thumb]:size-3 [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-laser ${compact ? 'h-8 lg:h-11' : 'h-11'}`} value={position} onChange={e => seek(Number(e.target.value))} />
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

function Karaoke() {
  const { song, playing, position, immersive, setImmersive, effects, lyrics: currentLyrics } = useStudio()
  const { line, fraction } = lyricAt(position, currentLyrics)
  const videoPreview = !!song.videoId && !song.tracks.some(track => track.trackType === 'Original')
  const stageButton = useRef<HTMLButtonElement>(null)
  function toggleFocus() {
    if (immersive) {
      setImmersive(false)
      if (document.fullscreenElement) void document.exitFullscreen().catch(() => {})
    } else {
      setImmersive(true)
      void document.documentElement.requestFullscreen?.()?.catch(() => {})
    }
    requestAnimationFrame(() => stageButton.current?.focus())
  }
  useEffect(() => {
    const onExit = () => { if (!document.fullscreenElement) setImmersive(false) }
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onExit() }
    document.addEventListener('fullscreenchange', onExit)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('fullscreenchange', onExit)
      document.removeEventListener('keydown', onKey)
      if (document.fullscreenElement) void document.exitFullscreen().catch(() => {})
      setImmersive(false)
    }
  }, [setImmersive])
  return <div className={immersive ? 'p-3 sm:p-6' : ''}>
    {!immersive && <PageTitle tag="IMMERSIVE SOUNDSTAGE" title="Karaoke Player" detail={videoPreview ? 'YouTube preview only. Upload authorized audio in Explore to create synchronized karaoke tracks.' : 'Play uploaded audio and use timestamped lyrics and vocal stems when processing is complete.'} />}
    <section className={`${panel} relative isolate flex flex-col overflow-hidden bg-[#0a1024] p-4 sm:p-6 ${immersive ? 'min-h-[calc(100dvh-3rem)] justify-center' : ''}`}>
      <div aria-hidden className="pointer-events-none absolute inset-0 -z-10 bg-[radial-gradient(ellipse_at_50%_30%,#24366a80,transparent_68%),radial-gradient(ellipse_at_bottom_right,#4d1c6470,transparent_65%)]" />
      <div className="flex items-center justify-between gap-2"><span className="flex items-center gap-2 text-xs font-semibold tracking-[.18em] text-laser"><span className="size-2 shrink-0 rounded-full bg-current shadow-[0_0_10px_currentColor]" />{videoPreview ? 'VIDEO PREVIEW' : 'SPATIAL STAGE'}</span><button ref={stageButton} className={secondary} onClick={toggleFocus}>{immersive ? <Minimize size={17} /> : <Maximize size={17} />}{immersive ? 'Exit fullscreen' : 'Fullscreen lyrics'}</button></div>
      {videoPreview ? <div className="mx-auto mt-5 w-full max-w-4xl"><iframe key={song.videoId} title={song.title} className="aspect-video w-full rounded-xl" src={`https://www.youtube-nocookie.com/embed/${song.videoId}`} allow="encrypted-media; picture-in-picture" allowFullScreen /><a href={`https://www.youtube.com/watch?v=${song.videoId}`} target="_blank" rel="noreferrer" className={`${secondary} mt-3`}>Open on YouTube <ArrowUpRight size={16} /></a></div> : <>
        <div className={`grid min-h-[370px] items-center gap-5 ${immersive ? '' : 'xl:grid-cols-[minmax(0,180px)_minmax(0,1fr)_minmax(0,200px)]'}`}>
          {!immersive && <div className="mt-4 flex min-w-0 items-center gap-3 xl:block"><Art art={song.art} className={`size-14 shrink-0 rounded-xl border border-violetbeam/35 shadow-[0_0_28px_#7656ff45] xl:aspect-square xl:h-auto xl:w-full ${effects && playing ? 'animate-[drift_5s_ease-in-out_infinite]' : ''}`} /><div className="min-w-0 xl:mt-3"><h2 className="truncate font-display text-xl font-bold">{song.title}</h2><p className="text-sm text-mute">{song.artist}</p></div></div>}
          <div className="relative min-w-0 px-1 py-5 text-center sm:px-4">
            <Wave count={59} signal className="pointer-events-none absolute inset-x-0 top-1/2 -z-10 h-40! opacity-20" live={playing} />
            {currentLyrics.length === 0 ? <p className="my-12 font-display text-lg text-[#a0aac5] sm:text-2xl">No timestamped lyrics yet. Process the uploaded audio track to generate lyrics.</p> : <>
              <p className="font-display text-lg text-[#a0aac5] sm:text-2xl">{currentLyrics[(line + currentLyrics.length - 1) % currentLyrics.length]?.text}</p>
              <p className="my-5 font-display text-[clamp(1.9rem,4.2vw,5rem)] leading-tight font-bold text-laser [text-shadow:0_0_24px_#00e5ff70]">{currentLyrics[line]?.words.length
                ? currentLyrics[line].words.map((word, i) => <span key={i} className={position >= word.startTime && position < word.endTime ? 'text-[#9bf8ff] underline decoration-laser decoration-2 underline-offset-8' : ''}>{i > 0 ? ' ' : ''}{word.text}</span>)
                : currentLyrics[line]?.text.split(' ').map((word, i, words) => <span key={i} className={i < Math.ceil(fraction * words.length) ? 'text-[#9bf8ff] underline decoration-laser decoration-2 underline-offset-8' : ''}>{word}{i < words.length - 1 ? ' ' : ''}</span>)}</p>
              <p className="font-display text-xl text-[#dce6ff] sm:text-3xl">{currentLyrics[(line + 1) % currentLyrics.length]?.text}</p>
            </>}
          </div>
          {!immersive && <aside className={`${panel} bg-[#10162a]/90 px-4 pt-3 pb-1`} aria-label="Stage audio controls"><h2 className="mb-1 flex items-center gap-2 font-display font-bold"><SlidersHorizontal size={17} className="text-laser" /> Stage Mix</h2><MixSliders compact /></aside>}
        </div>
        <div className="mx-auto mt-2 w-full max-w-[520px]"><Transport /><Timeline /></div>
      </>}
    </section>
  </div>
}

function Mixer() {
  const { mix, setMix, song, playing, volume, setVolume } = useStudio()
  return <>
    <PageTitle tag="SIGNAL LAB" title="Audio Control Center" detail="Mix processed instrumental and vocal tracks, then adjust pitch, tempo, echo, and reverb during playback. YouTube uses its own player controls.">
      <button className={secondary} onClick={() => { setMix(defaults); setVolume(72) }}><Repeat2 size={17} /> Reset mix</button>
    </PageTitle>
    <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_minmax(0,390px)]">
      <section className={`${panel} min-w-0 bg-[radial-gradient(ellipse_at_50%_70%,#251f46,transparent_73%)] p-4 sm:p-6`}>
        <h2 className="flex items-center gap-2 font-display text-xl font-bold"><AudioLines size={20} className="text-laser" /> Spatial Equalizer</h2>
        <div className="mt-4 overflow-hidden rounded-xl border border-edge bg-[repeating-linear-gradient(to_top,#161e38_0px,#161e38_1px,transparent_1px,transparent_24px)] px-4 [perspective:500px]"><Wave signal className="h-52! [transform:rotateX(17deg)]" count={58} live={playing} /></div>
        <p className="mt-2 text-sm text-mute">Live audio spectrum · {song.title}</p>
        <label className="mt-5 block text-sm"><span className="flex justify-between">Master Volume <span className="text-laser">{volume}%</span></span><input type="range" min={0} max={100} value={volume} onChange={e => setVolume(Number(e.target.value))} className="h-11 w-full" /></label>
        <Transport />
      </section>
      <section className={`${panel} p-4 sm:p-6`}><h2 className="mb-4 flex items-center gap-2 font-display text-xl font-bold"><SlidersHorizontal size={20} className="text-laser" /> Stem Mixer & Effects</h2><MixSliders /></section>
    </div>
  </>
}

function Settings() {
  const { effects, setEffects } = useStudio()
  return <>
    <PageTitle tag="STUDIO PREFERENCES" title="Settings" detail="Ambient motion is a local visual preference. Songs, favorites, playlists, and processing jobs are stored by the studio API." />
    <div className={`${panel} max-w-2xl p-5`}><label className="flex min-h-11 cursor-pointer items-center justify-between gap-4"><span><strong className="flex items-center gap-2"><Sparkles size={17} className="text-laser" /> Ambient motion</strong><span className="mt-1 block text-sm text-mute">Enable moving particles, signal bars, and interactive card depth.</span></span><input type="checkbox" className="size-5 shrink-0 accent-laser" checked={effects} onChange={e => setEffects(e.target.checked)} /></label></div>
  </>
}

const router = createBrowserRouter([{ Component: Shell, children: [
  { index: true, Component: Dashboard }, { path: 'explore', Component: Explorer }, { path: 'studio', Component: ProcessingStudio },
  { path: 'karaoke', Component: Karaoke }, { path: 'library', Component: Library }, { path: 'playlists/:id?', Component: Playlists },
  { path: 'mixer', Component: Mixer }, { path: 'settings', Component: Settings },
  { path: '*', Component: () => <PageTitle tag="404" title="Signal lost" detail="This studio route doesn’t exist."><Link className={primary} to="/"><Headphones size={17} /> Back to Home</Link></PageTitle> },
] }])

export default function App() {
  return <RouterProvider router={router} />
}
