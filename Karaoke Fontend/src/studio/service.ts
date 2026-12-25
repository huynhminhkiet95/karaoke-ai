import { apiUrl } from '../config/env'

export type AudioTrack = { id: string; trackType: 'Original' | 'Vocal' | 'Instrumental'; duration: number; streamUrl: string }
export type SongStatus = 'Ready' | 'In queue' | 'Queued' | 'Processing' | 'Uploaded' | 'Failed' | 'Preview'
export type Song = {
  id: string
  title: string
  artist: string
  duration: number
  art: number
  genre: string
  status: SongStatus
  sourceType: 'Upload' | 'YouTube'
  isFavorite: boolean
  playCount: number
  sourceUrl?: string
  thumbnailUrl?: string
  addedAt?: string
  tracks: AudioTrack[]
  videoId?: string
}
export type Playlist = { id: string; title: string; description: string; art: number; coverImage?: string; songs: string[] }
export type JobStatus = 'Queued' | 'Processing' | 'Completed' | 'Failed' | 'Cancelled'
export type Job = { id: string; songId: string; progress: number; currentStep: string; status: JobStatus; errorMessage?: string }
export type LyricWord = { text: string; startTime: number; endTime: number }
export type Lyric = {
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
  words: LyricWord[]
}
export type MixKey = 'vocal' | 'instrumental' | 'pitch' | 'tempo' | 'echo' | 'reverb'
export type Mix = Record<MixKey, number>

export const stages = [
  'Audio Source Validation',
  'Audio Preparation',
  'AI Vocal Separation',
  'Lyrics Recognition',
  'Lyrics Alignment',
  'Final Karaoke Generation',
]
export const mixerControls = [
  { key: 'vocal', label: 'Vocal guide', min: 0, max: 100, initial: 62, unit: '%' },
  { key: 'instrumental', label: 'Instrumental', min: 0, max: 100, initial: 85, unit: '%' },
  { key: 'pitch', label: 'Pitch', min: -12, max: 12, initial: 0, unit: ' st' },
  { key: 'tempo', label: 'Tempo', min: 60, max: 140, initial: 100, unit: '%' },
  { key: 'echo', label: 'Echo', min: 0, max: 100, initial: 16, unit: '%' },
  { key: 'reverb', label: 'Reverb', min: 0, max: 100, initial: 23, unit: '%' },
] as const
export const defaults = Object.fromEntries(mixerControls.map(control => [control.key, control.initial])) as Mix

export function lyricAt(seconds: number, lyrics: Lyric[]) {
  if (lyrics.length === 0)
    return { line: 0, fraction: 0 }
  let line = lyrics.findIndex(lyric => seconds >= lyric.startTime && seconds < lyric.endTime)
  if (line < 0) {
    line = lyrics.reduce((last, lyric, index) => lyric.startTime <= seconds ? index : last, 0)
  }
  const lyric = lyrics[line]
  return { line, fraction: Math.min(1, Math.max(0, (seconds - lyric.startTime) / Math.max(0.01, lyric.endTime - lyric.startTime))) }
}

export function time(seconds: number) {
  return `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`
}

export function parseYoutube(input: string) {
  try {
    const url = new URL(input.trim())
    if (!['https:', 'http:'].includes(url.protocol))
      return null
    const host = url.hostname.toLowerCase()
    const parts = url.pathname.split('/').filter(Boolean)
    const id = host === 'youtu.be'
      ? parts[0]
      : ['youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com'].includes(host)
        ? url.pathname === '/watch' ? url.searchParams.get('v') : ['shorts', 'embed', 'live'].includes(parts[0]) ? parts[1] : null
        : null
    return id && /^[\w-]{11}$/.test(id) ? id : null
  } catch {
    return null
  }
}

export class AudioMixer {
  private context?: AudioContext
  private master?: GainNode
  private analyser?: AnalyserNode
  private instrumentalGain?: GainNode
  private vocalGain?: GainNode
  private echoGain?: GainNode
  private reverbGain?: GainNode
  private instrumentalElement?: HTMLAudioElement
  private vocalElement?: HTMLAudioElement
  private connected = false
  private pendingMix = defaults
  private pendingVolume = 72

  async start(
    song: Song,
    mix: Mix,
    volume: number,
    position: number,
    instrumentalElement: HTMLAudioElement | null,
    vocalElement: HTMLAudioElement | null,
    isCurrent: () => boolean = () => true,
  ) {
    if (song.sourceType === 'YouTube')
      throw new Error('YouTube entries are available as embedded video previews only.')
    const instrumental = song.tracks.find(track => track.trackType === 'Instrumental')
      ?? song.tracks.find(track => track.trackType === 'Original')
      ?? song.tracks.find(track => track.trackType === 'Vocal')
    if (!instrumental || !instrumentalElement || !vocalElement)
      throw new Error('This song has no playable uploaded or processed audio track.')

    this.instrumentalElement = instrumentalElement
    this.vocalElement = vocalElement
    this.loadTrack(instrumentalElement, instrumental.id, instrumental.streamUrl)
    const vocal = song.tracks.find(track => track.trackType === 'Vocal' && track.id !== instrumental.id)
    if (vocal)
      this.loadTrack(vocalElement, vocal.id, vocal.streamUrl)
    else {
      vocalElement.pause()
      vocalElement.removeAttribute('src')
      vocalElement.dataset.trackId = ''
      vocalElement.load()
    }

    this.connectGraph()
    await this.context!.resume()
    if (!isCurrent())
      return
    this.configure(mix, volume)
    this.seek(position)
    const playback = [instrumentalElement.play()]
    if (vocal)
      playback.push(vocalElement.play())
    else
      vocalElement.pause()
    await Promise.all(playback)
  }

  configure(mix: Mix, volume: number) {
    this.pendingMix = mix
    this.pendingVolume = volume
    if (!this.context || !this.master)
      return

    const now = this.context.currentTime
    this.master.gain.setTargetAtTime(volume / 100, now, 0.02)
    this.instrumentalGain?.gain.setTargetAtTime(mix.instrumental / 100, now, 0.02)
    this.vocalGain?.gain.setTargetAtTime(mix.vocal / 100, now, 0.02)
    this.echoGain?.gain.setTargetAtTime(mix.echo / 250, now, 0.03)
    this.reverbGain?.gain.setTargetAtTime(mix.reverb / 180, now, 0.03)

    const playbackRate = mix.tempo / 100 * 2 ** (mix.pitch / 12)
    for (const element of [this.instrumentalElement, this.vocalElement]) {
      if (element) {
        element.preservesPitch = false
        element.playbackRate = playbackRate
      }
    }
  }

  seek(position: number) {
    for (const element of [this.instrumentalElement, this.vocalElement]) {
      if (element && element.src)
        element.currentTime = position
    }
  }

  silence() {
    this.instrumentalElement?.pause()
    this.vocalElement?.pause()
  }

  dispose() {
    this.silence()
    for (const element of [this.instrumentalElement, this.vocalElement]) {
      if (!element)
        continue
      element.removeAttribute('src')
      delete element.dataset.trackId
      element.load()
    }
    this.context?.close().catch(() => {})
    this.context = undefined
    this.master = undefined
    this.analyser = undefined
    this.instrumentalGain = undefined
    this.vocalGain = undefined
    this.echoGain = undefined
    this.reverbGain = undefined
    this.instrumentalElement = undefined
    this.vocalElement = undefined
    this.connected = false
  }

  spectrum(values: Uint8Array<ArrayBuffer>) {
    this.analyser?.getByteFrequencyData(values)
  }

  private loadTrack(element: HTMLAudioElement, trackId: string, streamUrl: string) {
    if (element.dataset.trackId === trackId)
      return
    element.pause()
    element.crossOrigin = 'anonymous'
    element.src = apiUrl(streamUrl)
    element.dataset.trackId = trackId
    element.load()
  }

  private connectGraph() {
    if (!this.instrumentalElement || !this.vocalElement)
      return
    if (this.connected && this.context?.state !== 'closed')
      return
    this.connected = false

    const context = this.context = new AudioContext()
    this.master = context.createGain()
    this.analyser = context.createAnalyser()
    this.analyser.fftSize = 256
    this.master.connect(this.analyser).connect(context.destination)

    const delay = context.createDelay()
    delay.delayTime.value = 0.29
    this.echoGain = context.createGain()
    delay.connect(this.echoGain).connect(this.master)

    const convolver = context.createConvolver()
    const impulse = context.createBuffer(2, Math.floor(context.sampleRate * 0.85), context.sampleRate)
    for (let channel = 0; channel < 2; channel++) {
      const samples = impulse.getChannelData(channel)
      for (let index = 0; index < samples.length; index++)
        samples[index] = (Math.random() * 2 - 1) * (1 - index / samples.length) ** 3
    }
    convolver.buffer = impulse
    this.reverbGain = context.createGain()
    convolver.connect(this.reverbGain).connect(this.master)

    this.instrumentalGain = this.connectElement(this.instrumentalElement, delay, convolver)
    this.vocalGain = this.connectElement(this.vocalElement, delay, convolver)
    this.connected = true
    this.configure(this.pendingMix, this.pendingVolume)
  }

  private connectElement(element: HTMLAudioElement, delay: DelayNode, convolver: ConvolverNode) {
    const source = this.context!.createMediaElementSource(element)
    const gain = this.context!.createGain()
    source.connect(gain)
    gain.connect(this.master!)
    gain.connect(delay)
    gain.connect(convolver)
    return gain
  }
}
