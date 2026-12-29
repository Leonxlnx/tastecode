/**
 * A voice message in a chat: play, its sound as a row of bars, and its length. The bars fill
 * as it plays; pressing them goes there. One plays at a time in the window.
 *
 * The recording comes from this window for a message just sent, else from TasteCode's server
 * once the message comes into view (recordings.ts). Its length is known from its name, so the
 * message has its size before its sound is there.
 */
import { voiceMessageMs } from '@harness/contracts/voice-message'
import { useEffect, useRef, useState, type PointerEvent } from 'react'
import { whenSeen } from '../../chat/highlight'
import { clockOf, VOICE_MESSAGE } from '../../engine/chat/voice-messages'
import { PlayIcon } from '../../icons'
import { clock } from '../../voice-recorder'
import { MicIcon, PauseIcon } from '../composer/icons'
import { barsFor, recordingOf, sentNow, type Recording } from './recordings'
import '../../styles/features/voice.css'

/** A bar and the gap after it, and the height they are drawn in. */
const STEP = 4
const TALL = 20
const LOW = 0.1

/** The one that plays now. */
let playing: HTMLAudioElement | null = null

function barsPath(levels: readonly number[]): string {
  return levels
    .map((level, bar) => {
      const half = (Math.max(LOW, level) * (TALL - 2)) / 2
      const x = bar * STEP + 1
      return `M${x} ${(TALL / 2 - half).toFixed(1)}V${(TALL / 2 + half).toFixed(1)}`
    })
    .join('')
}

export function VoiceMessage({
  chat,
  file,
  path,
}: {
  chat: string | undefined
  /** The name it was sent under, or its file's. */
  file: string
  /** Where the server keeps it; absent until it does. */
  path: string | undefined
}) {
  const ms = voiceMessageMs(file) ?? voiceMessageMs(path ?? '') ?? 0
  const bars = barsFor(ms)
  const root = useRef<HTMLSpanElement>(null)
  const audio = useRef<HTMLAudioElement | null>(null)
  const [recording, setRecording] = useState<Recording | null>(() => sentNow(file) ?? null)
  const [lost, setLost] = useState(false)
  const [state, setState] = useState<'idle' | 'playing'>('idle')
  const [at, setAt] = useState(0)

  useEffect(() => {
    const el = root.current
    if (!el || !chat || !path) return
    let alive = true
    const stop = whenSeen(el, () => {
      void recordingOf(chat, path, file, ms).then((read) => {
        if (!alive) return
        if (read) setRecording(read)
        setLost(!read)
      })
    })
    return () => {
      alive = false
      stop()
    }
  }, [chat, path, file, ms])

  // Its row goes: its sound does too.
  useEffect(
    () => () => {
      const sound = audio.current
      audio.current = null
      sound?.pause()
      if (playing === sound) playing = null
    },
    [],
  )

  /** The place it is at, drawn each frame while it plays. */
  useEffect(() => {
    if (state !== 'playing') return
    let frame = requestAnimationFrame(function draw() {
      const sound = audio.current
      if (sound && !sound.ended) setAt(sound.currentTime * 1_000)
      frame = requestAnimationFrame(draw)
    })
    return () => cancelAnimationFrame(frame)
  }, [state])

  const soundOf = (from: Recording) => {
    if (audio.current?.src === from.url) return audio.current
    const sound = new Audio(from.url)
    sound.addEventListener('play', () => setState('playing'))
    sound.addEventListener('pause', () => setState('idle'))
    sound.addEventListener('ended', () => {
      setState('idle')
      setAt(0)
    })
    audio.current = sound
    return sound
  }

  const play = async () => {
    // Read again rather than from the state: its URL is gone once many others were read since.
    const from = chat && path ? await recordingOf(chat, path, file, ms) : recording
    if (!from) return setLost(true)
    const sound = soundOf(from)
    if (playing !== sound) playing?.pause()
    playing = sound
    sound.currentTime = at / 1_000
    await sound.play().catch(() => setState('idle'))
  }

  const goTo = (e: PointerEvent<HTMLSpanElement>) => {
    if (!recording) return
    const { left, width } = e.currentTarget.getBoundingClientRect()
    const next = Math.min(1, Math.max(0, (e.clientX - left) / width)) * ms
    setAt(next)
    if (audio.current) audio.current.currentTime = next / 1_000
  }

  const on = state === 'playing'
  const wide = bars * STEP - 2
  const path2d = barsPath(recording?.levels ?? Array.from({ length: bars }, () => 0))
  const done = ms > 0 ? Math.min(1, at / ms) : 0
  return (
    <span
      ref={root}
      className="f-voice"
      data-on={on || undefined}
      title={lost ? 'This recording can’t be read any more.' : undefined}
    >
      <button
        type="button"
        className="f-voice__play"
        aria-label={`${on ? 'Pause' : 'Play'} voice message, ${clockOf(ms)}`}
        disabled={lost || !recording}
        onClick={() => (on ? audio.current?.pause() : void play())}
      >
        {on ? <PauseIcon /> : <PlayIcon />}
      </button>
      <span className="f-voice__bars" style={{ width: wide }} onPointerDown={goTo} aria-hidden>
        <svg width={wide} height={TALL} viewBox={`0 0 ${wide} ${TALL}`}>
          <path d={path2d} />
        </svg>
        <svg
          className="f-voice__done"
          width={wide}
          height={TALL}
          viewBox={`0 0 ${wide} ${TALL}`}
          style={{ clipPath: `inset(0 ${(1 - done) * 100}% 0 0)` }}
        >
          <path d={path2d} />
        </svg>
      </span>
      <span className="f-voice__time" aria-hidden>
        {at > 0 ? clock(at) : clockOf(ms)}
      </span>
    </span>
  )
}

/** A voice message where there is no room to play it: a row of the queue. */
export function VoiceChip({ file }: { file: string }) {
  return (
    <span className="yl-msg__chip" title={VOICE_MESSAGE}>
      <MicIcon size={13} />
      <span className="yl-msg__name">
        {VOICE_MESSAGE} {clockOf(voiceMessageMs(file) ?? 0)}
      </span>
    </span>
  )
}
