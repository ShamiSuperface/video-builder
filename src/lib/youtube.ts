/**
 * YouTube helpers: parse links, load the IFrame Player API, and record the
 * audio of this tab (or another tab) with getDisplayMedia + MediaRecorder.
 *
 * A static site can't download YouTube's audio file (no CORS, signed URLs),
 * so the song is captured while it plays, in real time, through Chrome's
 * "share tab audio". Nothing leaves the user's browser.
 */

/** Returns the 11-character video id of a YouTube link (or a bare id), or null. */
export function parseYouTubeId(input: string): string | null {
  const s = input.trim()
  if (/^[\w-]{11}$/.test(s)) return s
  let url: URL
  try {
    url = new URL(/^https?:\/\//i.test(s) ? s : `https://${s}`)
  } catch {
    return null
  }
  const host = url.hostname.replace(/^(www\.|m\.|music\.)/, '')
  let id: string | null = null
  if (host === 'youtu.be') id = url.pathname.split('/')[1] ?? null
  else if (host === 'youtube.com' || host === 'youtube-nocookie.com') {
    id = url.searchParams.get('v')
    if (!id) {
      const m = url.pathname.match(/^\/(?:shorts|embed|live|v)\/([\w-]{11})/)
      id = m?.[1] ?? null
    }
  }
  return id && /^[\w-]{11}$/.test(id) ? id : null
}

/** Parses "75", "1:15" or "1:02:03" into seconds; empty gives undefined. */
export function parseTime(s: string): number | undefined {
  const t = s.trim()
  if (!t) return undefined
  const parts = t.split(':').map(Number)
  if (parts.some((n) => !Number.isFinite(n) || n < 0)) return undefined
  return parts.reduce((acc, n) => acc * 60 + n, 0)
}

export function formatTime(sec: number): string {
  const s = Math.max(0, Math.floor(sec))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

// Minimal typing of the parts of the IFrame Player API we use.
export interface YTPlayer {
  playVideo(): void
  pauseVideo(): void
  stopVideo(): void
  seekTo(seconds: number, allowSeekAhead: boolean): void
  getCurrentTime(): number
  getDuration(): number
  getPlayerState(): number
  getVideoData(): { title?: string; video_id?: string }
  destroy(): void
}

interface YTNamespace {
  Player: new (
    el: HTMLElement,
    opts: {
      videoId: string
      host?: string
      width?: number | string
      height?: number | string
      playerVars?: Record<string, string | number>
      events?: {
        onReady?: (e: { target: YTPlayer }) => void
        onStateChange?: (e: { data: number; target: YTPlayer }) => void
        onError?: (e: { data: number }) => void
      }
    },
  ) => YTPlayer
}

export const YT_STATE = { UNSTARTED: -1, ENDED: 0, PLAYING: 1, PAUSED: 2, BUFFERING: 3, CUED: 5 } as const

declare global {
  interface Window {
    YT?: YTNamespace
    onYouTubeIframeAPIReady?: () => void
  }
}

let apiPromise: Promise<YTNamespace> | null = null

export function loadYouTubeApi(): Promise<YTNamespace> {
  if (window.YT?.Player) return Promise.resolve(window.YT)
  if (apiPromise) return apiPromise
  apiPromise = new Promise((resolve, reject) => {
    const prev = window.onYouTubeIframeAPIReady
    window.onYouTubeIframeAPIReady = () => {
      prev?.()
      resolve(window.YT!)
    }
    const script = document.createElement('script')
    script.src = 'https://www.youtube.com/iframe_api'
    script.onerror = () => {
      apiPromise = null
      reject(new Error('לא הצלחתי לטעון את נגן יוטיוב'))
    }
    document.head.appendChild(script)
  })
  return apiPromise
}

export function playerErrorText(code: number): string {
  if (code === 101 || code === 150 || code === 153)
    return 'בעל הסרטון לא מאפשר לנגן אותו מחוץ ליוטיוב. אפשר להקליט מלשונית יוטיוב נפרדת (הכפתור למטה).'
  if (code === 100) return 'הסרטון לא נמצא, או שהוא פרטי.'
  if (code === 2) return 'הקישור לא תקין.'
  return `נגן יוטיוב החזיר שגיאה ${code}.`
}

/** True when this browser can capture a tab's audio (Chrome / Edge on desktop). */
export function canCaptureTabAudio(): boolean {
  return !!navigator.mediaDevices?.getDisplayMedia && typeof MediaRecorder !== 'undefined'
}

/**
 * Asks the user to share a tab with its audio and returns the audio track only.
 * `thisTab` pre-selects the current tab (Chrome's preferCurrentTab).
 */
export async function captureTabAudio(thisTab: boolean): Promise<MediaStream> {
  const opts = {
    video: true,
    audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
    preferCurrentTab: thisTab,
    selfBrowserSurface: thisTab ? 'include' : 'exclude',
    surfaceSwitching: 'exclude',
    systemAudio: 'exclude',
    // Keep hearing the song while it is recorded.
    suppressLocalAudioPlayback: false,
  } as DisplayMediaStreamOptions
  const stream = await navigator.mediaDevices.getDisplayMedia(opts)
  // Only the audio is needed; drop the picture right away.
  for (const t of stream.getVideoTracks()) t.stop()
  const audio = stream.getAudioTracks()
  if (!audio.length) {
    throw new Error('לא שותף שמע. בחלון השיתוף צריך לבחור לשונית ולסמן "שיתוף גם של האודיו של הלשונית".')
  }
  return new MediaStream(audio)
}

export function audioRecorder(stream: MediaStream): MediaRecorder {
  const types = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus']
  const mimeType = types.find((t) => MediaRecorder.isTypeSupported(t))
  return new MediaRecorder(stream, { mimeType, audioBitsPerSecond: 192_000 })
}

export function extensionFor(mime: string): string {
  if (mime.includes('mp4')) return 'm4a'
  if (mime.includes('ogg')) return 'ogg'
  return 'webm'
}

/** A file name that is safe on Windows and macOS. */
export function safeFileName(title: string): string {
  return title.replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'youtube'
}
