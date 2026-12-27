import { useEffect, useRef, useState } from 'react'
import {
  audioRecorder,
  canCaptureTabAudio,
  captureTabAudio,
  extensionFor,
  formatTime,
  loadYouTubeApi,
  parseTime,
  parseYouTubeId,
  playerErrorText,
  safeFileName,
  YT_STATE,
  type YTPlayer,
} from './lib/youtube'

interface Props {
  /** Called with the recorded song; the app analyses it like an uploaded file. */
  onFile: (file: File) => void | Promise<void>
}

type Phase = 'idle' | 'loading' | 'ready' | 'recording' | 'recordingOther'

interface Session {
  recorder: MediaRecorder
  stream: MediaStream
  chunks: Blob[]
  timer: number
  /** Seconds actually recorded so far (other-tab mode). */
  startedAt: number
}

export default function YouTubeMusic({ onFile }: Props) {
  const [url, setUrl] = useState('')
  const [phase, setPhase] = useState<Phase>('idle')
  const [error, setError] = useState('')
  const [start, setStart] = useState('')
  const [end, setEnd] = useState('')
  const [progress, setProgress] = useState('')
  const [title, setTitle] = useState('')
  const holder = useRef<HTMLDivElement>(null)
  const player = useRef<YTPlayer | null>(null)
  const session = useRef<Session | null>(null)
  const endAt = useRef<number | undefined>(undefined)
  const titleRef = useRef('')
  const supported = canCaptureTabAudio()

  useEffect(
    () => () => {
      abort()
      player.current?.destroy()
    },
    [],
  )

  async function load() {
    setError('')
    const id = parseYouTubeId(url)
    if (!id) {
      setError('זה לא נראה כמו קישור יוטיוב.')
      return
    }
    setPhase('loading')
    try {
      const YT = await loadYouTubeApi()
      player.current?.destroy()
      player.current = null
      // The API replaces the element it gets, so give it a fresh child.
      const el = document.createElement('div')
      holder.current!.replaceChildren(el)
      player.current = new YT.Player(el, {
        videoId: id,
        host: 'https://www.youtube-nocookie.com',
        width: '100%',
        height: '100%',
        playerVars: { playsinline: 1, rel: 0 },
        events: {
          onReady: (e) => {
            titleRef.current = e.target.getVideoData().title ?? ''
            setTitle(titleRef.current)
            setPhase('ready')
          },
          onStateChange: (e) => onState(e.data),
          onError: (e) => {
            setError(playerErrorText(e.data))
            if (session.current) abort()
            setPhase('ready')
          },
        },
      })
    } catch (e) {
      setError((e as Error).message)
      setPhase('idle')
    }
  }

  function onState(state: number) {
    const rec = session.current?.recorder
    if (!rec || phaseRef.current !== 'recording') return
    if (state === YT_STATE.PLAYING) {
      if (rec.state === 'inactive') rec.start(1000)
      else if (rec.state === 'paused') rec.resume()
    } else if (state === YT_STATE.PAUSED || state === YT_STATE.BUFFERING) {
      // Pausing the recorder keeps buffering gaps out of the song.
      if (rec.state === 'recording') rec.pause()
    } else if (state === YT_STATE.ENDED) {
      finish()
    }
  }

  // onState runs from the player's callbacks, which keep the first closure.
  const phaseRef = useRef<Phase>(phase)
  phaseRef.current = phase

  async function recordHere() {
    const p = player.current
    if (!p) return
    setError('')
    const from = parseTime(start) ?? 0
    const to = parseTime(end)
    if (to !== undefined && to <= from) {
      setError('זמן הסיום צריך להיות אחרי זמן ההתחלה.')
      return
    }
    endAt.current = to
    let stream: MediaStream
    try {
      stream = await captureTabAudio(true)
    } catch (e) {
      setError(shareError(e))
      return
    }
    begin(stream, false)
    setPhase('recording')
    phaseRef.current = 'recording'
    p.seekTo(from, true)
    p.playVideo()
  }

  async function recordOtherTab() {
    setError('')
    let stream: MediaStream
    try {
      stream = await captureTabAudio(false)
    } catch (e) {
      setError(shareError(e))
      return
    }
    endAt.current = undefined
    begin(stream, true)
    session.current!.recorder.start(1000)
    setPhase('recordingOther')
    phaseRef.current = 'recordingOther'
  }

  function begin(stream: MediaStream, other: boolean) {
    const recorder = audioRecorder(stream)
    const chunks: Blob[] = []
    recorder.ondataavailable = (e) => e.data.size && chunks.push(e.data)
    // The user stopped sharing from Chrome's bar: keep what was recorded.
    stream.getAudioTracks()[0].addEventListener('ended', () => finish())
    const timer = window.setInterval(() => {
      const p = player.current
      if (other) {
        setProgress(`הוקלטו ${formatTime((performance.now() - (session.current?.startedAt ?? 0)) / 1000)}`)
        return
      }
      if (!p) return
      const t = p.getCurrentTime()
      const total = endAt.current ?? p.getDuration()
      setProgress(`${formatTime(t)} / ${formatTime(total)}`)
      if (endAt.current !== undefined && t >= endAt.current) finish()
    }, 250)
    session.current = { recorder, stream, chunks, timer, startedAt: performance.now() }
  }

  function stopSession(): Session | null {
    const s = session.current
    if (!s) return null
    session.current = null
    window.clearInterval(s.timer)
    for (const t of s.stream.getTracks()) t.stop()
    player.current?.pauseVideo()
    setProgress('')
    setPhase(player.current ? 'ready' : 'idle')
    return s
  }

  function abort() {
    const s = stopSession()
    if (s && s.recorder.state !== 'inactive') {
      s.recorder.ondataavailable = null
      s.recorder.stop()
    }
  }

  function finish() {
    const s = stopSession()
    if (!s) return
    const { recorder, chunks } = s
    const done = () => {
      const type = recorder.mimeType || 'audio/webm'
      const blob = new Blob(chunks, { type })
      if (blob.size < 8000) {
        setError('ההקלטה ריקה. בדקו שסימנתם "שיתוף גם של האודיו של הלשונית" ושהסרטון התנגן.')
        return
      }
      const name = `${safeFileName(titleRef.current || 'youtube')}.${extensionFor(type)}`
      void onFile(new File([blob], name, { type }))
    }
    if (recorder.state === 'inactive') done()
    else {
      recorder.onstop = done
      recorder.stop()
    }
  }

  if (!supported) {
    return (
      <p className="hint">
        הקלטת מוזיקה מיוטיוב עובדת רק ב-Chrome או Edge במחשב. בדפדפן הזה אפשר להעלות קובץ שיר.
      </p>
    )
  }

  const recording = phase === 'recording' || phase === 'recordingOther'

  return (
    <div className="youtube">
      <div className="row">
        <input
          className="youtube-url"
          type="url"
          dir="ltr"
          placeholder="https://www.youtube.com/watch?v=…"
          value={url}
          disabled={recording}
          onChange={(e) => setUrl(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && load()}
        />
        <button className="secondary" onClick={load} disabled={!url.trim() || recording || phase === 'loading'}>
          {phase === 'loading' ? 'טוען…' : 'טען מיוטיוב'}
        </button>
      </div>

      <div className={`youtube-player${phase === 'idle' || phase === 'loading' ? ' hidden' : ''}`} ref={holder} />

      {(phase === 'ready' || phase === 'recording') && (
        <div className="row">
          {title && <strong className="youtube-title">{title}</strong>}
          <label>
            מ-{' '}
            <input
              className="time"
              dir="ltr"
              placeholder="0:00"
              value={start}
              disabled={recording}
              onChange={(e) => setStart(e.target.value)}
            />
          </label>
          <label>
            עד{' '}
            <input
              className="time"
              dir="ltr"
              placeholder="סוף"
              value={end}
              disabled={recording}
              onChange={(e) => setEnd(e.target.value)}
            />
          </label>
          {phase === 'ready' ? (
            <button onClick={recordHere}>● השתמש במוזיקה מהסרטון</button>
          ) : (
            <>
              <span className="rec">
                ● מקליט <span dir="ltr">{progress}</span>
              </span>
              <button className="secondary" onClick={finish}>
                עצור ושמור
              </button>
              <button className="secondary" onClick={abort}>
                ביטול
              </button>
            </>
          )}
        </div>
      )}

      {phase === 'recordingOther' ? (
        <div className="row">
          <span className="rec">
            ● מקליט מהלשונית השנייה <span dir="ltr">{progress}</span>
          </span>
          <button onClick={finish}>עצור ושמור</button>
          <button className="secondary" onClick={abort}>
            ביטול
          </button>
        </div>
      ) : (
        !recording && (
          <div className="row">
            <button className="link" onClick={recordOtherTab}>
              הסרטון לא מתנגן כאן? הקלטה מלשונית יוטיוב אחרת
            </button>
          </div>
        )
      )}

      {error && <p className="error">{error}</p>}

      <p className="hint">
        יוטיוב לא מאפשר להוריד את קובץ השמע, לכן השיר מוקלט בזמן שהוא מתנגן, באורך השיר עצמו. ב"השתמש במוזיקה"
        Chrome יבקש לשתף את הלשונית הזאת: יש להשאיר מסומן "שיתוף גם של האודיו של הלשונית". ההקלטה נעצרת בסוף
        הסרטון או בזמן "עד", ונטענת כאן כמו שיר שהועלה. פרסומת שמתנגנת באמצע תיכנס להקלטה, ולכן כדאי להאזין לתוצאה.
        ההקלטה נשארת בדפדפן שלכם בלבד. השתמשו רק במוזיקה שמותר לכם להשתמש בה.
      </p>
    </div>
  )
}

function shareError(e: unknown): string {
  const err = e as Error
  if (err.name === 'NotAllowedError') return 'השיתוף בוטל.'
  return err.message || 'לא הצלחתי להתחיל את ההקלטה.'
}
