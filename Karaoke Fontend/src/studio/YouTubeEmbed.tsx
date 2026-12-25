import { useEffect, useRef, type CSSProperties } from 'react'

type YouTubePlayerApi = {
  PlayerState: { ENDED: number }
  Player: new (element: HTMLIFrameElement, options: {
    videoId: string
    playerVars: Record<string, string | number>
    events: {
      onReady: (event: { target: YouTubePlayerControls }) => void
      onStateChange: (event: { data: number }) => void
    }
  }) => YouTubePlayerControls
}

export type YouTubePlayerControls = {
  destroy: () => void
  playVideo: () => void
  pauseVideo: () => void
  seekTo: (seconds: number, allowSeekAhead: boolean) => void
  setVolume: (volume: number) => void
  mute: () => void
  unMute: () => void
  getCurrentTime: () => number
  getDuration: () => number
}

declare global {
  interface Window {
    YT?: YouTubePlayerApi
    onYouTubeIframeAPIReady?: () => void
  }
}

let apiReady: Promise<YouTubePlayerApi> | undefined

function loadPlayerApi() {
  if (window.YT?.Player) return Promise.resolve(window.YT)
  if (apiReady) return apiReady
  apiReady = new Promise<YouTubePlayerApi>((resolve, reject) => {
    const previousReady = window.onYouTubeIframeAPIReady
    window.onYouTubeIframeAPIReady = () => {
      try {
        previousReady?.()
      } finally {
        if (window.YT?.Player) resolve(window.YT)
        else reject(new Error('The YouTube player API did not initialize.'))
      }
    }
    let script = document.querySelector<HTMLScriptElement>('script[src="https://www.youtube.com/iframe_api"]')
    if (!script) {
      script = document.createElement('script')
      script.src = 'https://www.youtube.com/iframe_api'
      script.async = true
      document.head.appendChild(script)
    }
    script.addEventListener('error', () => reject(new Error('The YouTube player API could not be loaded.')), { once: true })
  })
  return apiReady
}

export default function YouTubeEmbed({ videoId, title, autoplay, onEnded, onPlayerReady, onPlaybackStateChange, onTimeUpdate, style }: {
  videoId: string
  title: string
  autoplay: boolean
  onEnded: () => void
  onPlayerReady?: (player: YouTubePlayerControls | null) => void
  onPlaybackStateChange?: (state: number) => void
  onTimeUpdate?: (position: number, duration: number) => void
  style?: CSSProperties
}) {
  const iframe = useRef<HTMLIFrameElement>(null)
  const handlers = useRef({ onEnded, onPlayerReady, onPlaybackStateChange, onTimeUpdate })
  useEffect(() => { handlers.current = { onEnded, onPlayerReady, onPlaybackStateChange, onTimeUpdate } }, [onEnded, onPlayerReady, onPlaybackStateChange, onTimeUpdate])
  useEffect(() => {
    let cancelled = false
    let player: YouTubePlayerControls | undefined
    let progressTimer: number | undefined
    void loadPlayerApi().then(api => {
      if (cancelled || !iframe.current) return
      player = new api.Player(iframe.current, {
        videoId,
        playerVars: { autoplay: autoplay ? 1 : 0, playsinline: 1, enablejsapi: 1, origin: window.location.origin },
        events: {
          onReady: event => {
            handlers.current.onPlayerReady?.(event.target)
            progressTimer = window.setInterval(() => {
              const position = event.target.getCurrentTime()
              const duration = event.target.getDuration()
              if (Number.isFinite(position) && Number.isFinite(duration))
                handlers.current.onTimeUpdate?.(position, duration)
            }, 500)
          },
          onStateChange: event => {
            handlers.current.onPlaybackStateChange?.(event.data)
            if (event.data === api.PlayerState.ENDED) handlers.current.onEnded()
          },
        },
      })
    }).catch(() => {})
    return () => {
      cancelled = true
      if (progressTimer !== undefined) window.clearInterval(progressTimer)
      handlers.current.onPlayerReady?.(null)
      player?.destroy()
    }
  }, [videoId, autoplay])
  return <iframe
    ref={iframe}
    title={title}
    className="aspect-video w-full rounded-xl"
    style={style}
    src={`https://www.youtube-nocookie.com/embed/${videoId}?autoplay=${autoplay ? 1 : 0}&playsinline=1&enablejsapi=1&origin=${encodeURIComponent(window.location.origin)}`}
    allow="autoplay; encrypted-media; picture-in-picture"
    allowFullScreen
  />
}
