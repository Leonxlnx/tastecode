/**
 * Dictation in the chat box: a microphone by the model, offered when TasteCode's server says
 * the agent the message goes to can dictate (Codex, signed in: features/composer/voice.ts).
 * Pressing it records (the first time, the system asks for the microphone); while it
 * records, the microphone's place holds a bar: Discard, the sound's level as a row of thin
 * bars, the time, and Stop. Stop turns what was said into text, put in where you were
 * typing; sending while it records (Enter, or Send with something typed) turns it into text
 * and sends the lot. While it's being turned into text the bar says so, with Cancel. Escape
 * throws the recording, or the text on its way, away. A recording stops by itself at two
 * minutes. What went wrong (no microphone, not allowed, nothing heard, the transcription
 * failed) shows as a line over the box, as the box's other notes do, until you try again or
 * go on typing.
 *
 * The behaviour is the classic client's (apps/web `ComposerVoiceControl.tsx`,
 * `ComposerVoiceRecorderBar.tsx`); the recorder is voice-recorder.ts. While the agent works
 * the microphone stands back (send is Stop then), as it did there.
 */
import { useEffect, useRef, useState, type CSSProperties, type RefObject } from 'react'
import { RunningIcon, StopIcon } from './icons'
import { caretAt, textAround } from './message'
import { Tip } from './Tip'
import { CrossIcon, MicIcon } from './features/composer/icons'
import {
  cancelTranscription,
  checkVoice,
  transcribe,
  useVoiceAvailable,
} from './features/composer/voice'
import {
  clock,
  createRecorder,
  MAX_RECORDING_MS,
  micProblem,
  type Recorder,
} from './voice-recorder'

type State = 'idle' | 'starting' | 'recording' | 'transcribing'

/** How many of the last levels the bar shows. */
const BARS = 24
const NOTHING_HEARD = 'No sound came through. Check the microphone and try again.'
const DIDNT_WORK = 'The dictation didn’t work.'

export function Voice({
  agent,
  busy = false,
  field,
  form,
  place,
}: {
  /** The agent the message goes to; null: none can take it. */
  agent: string | null
  /** The agent is working: no new recording starts. */
  busy?: boolean
  field: RefObject<HTMLDivElement | null>
  form: RefObject<HTMLFormElement | null>
  /** Where you were last typing in the box. */
  place: () => Range
}) {
  const available = useVoiceAvailable(agent)
  const [state, setState] = useState<State>('idle')
  const [error, setError] = useState<string | null>(null)
  const [levels, setLevels] = useState<number[]>([])
  const [elapsed, setElapsed] = useState(0)
  // What async steps check: the state as it is now, which recording is the current one (a
  // cancel or a new agent makes the rest stale), the recorder, the transcription asked for,
  // and whether the text is to be sent once it comes.
  const now = useRef<State>('idle')
  const run = useRef(0)
  const recorder = useRef<Recorder | null>(null)
  const asked = useRef<string | null>(null)
  const sendAfter = useRef(false)

  const to = (next: State) => {
    now.current = next
    setState(next)
  }

  /** Throws away whatever is under way. */
  const cancel = () => {
    run.current += 1
    if (asked.current) cancelTranscription(asked.current)
    asked.current = null
    void recorder.current?.cancel()
    recorder.current = null
    sendAfter.current = false
    setError(null)
    to('idle')
  }

  // Asked whether the agent can dictate as the box comes to it; another agent, or the box
  // going, ends what was under way.
  useEffect(() => {
    if (agent) checkVoice(agent)
    return cancel
  }, [agent])

  const start = async () => {
    if (now.current !== 'idle') return
    setError(null)
    setLevels([])
    setElapsed(0)
    to('starting')
    const mine = ++run.current
    const made = createRecorder((level) =>
      setLevels((all) => (all.length < BARS ? [...all, level] : [...all.slice(1), level])),
    )
    recorder.current = made
    try {
      await made.start()
      if (run.current === mine) to('recording')
    } catch (problem) {
      if (run.current !== mine) return
      recorder.current = null
      to('idle')
      setError(micProblem(problem))
    }
  }

  /** What was said, where you were typing, a space either side where the words need one. */
  const put = (words: string, send: boolean) => {
    const box = field.current
    const spoken = words.trim()
    if (!box || !spoken) return
    box.focus({ preventScroll: true })
    const at = place()
    caretAt(at)
    const { before, after } = textAround(at)
    const lead = before && !/\s$/.test(before) ? ' ' : ''
    const trail = after && !/^\s/.test(after) ? ' ' : ''
    document.execCommand('insertText', false, `${lead}${spoken}${trail}`)
    // Once the box has read its new text back.
    if (send) setTimeout(() => form.current?.requestSubmit(), 0)
  }

  /** Stops, and turns the recording into text; `send`: then sends the message. */
  const finish = async (send: boolean) => {
    if (now.current !== 'recording') return
    const mine = run.current
    const made = recorder.current
    recorder.current = null
    sendAfter.current = send
    to('transcribing')
    const clip = await made?.stop()
    if (run.current !== mine) return
    if (!clip) {
      to('idle')
      setError(NOTHING_HEARD)
      return
    }
    const { id, text } = transcribe(clip.audio, clip.durationMs)
    asked.current = id
    try {
      const words = await text
      if (run.current === mine) put(words, sendAfter.current)
    } catch (problem) {
      if (run.current === mine)
        setError(problem instanceof Error && problem.message ? problem.message : DIDNT_WORK)
    } finally {
      if (run.current === mine) {
        asked.current = null
        sendAfter.current = false
        to('idle')
      }
    }
  }

  // What went wrong stays until you try again or go on typing.
  useEffect(() => {
    const box = field.current
    if (!error || !box) return
    const clear = () => setError(null)
    box.addEventListener('input', clear)
    return () => box.removeEventListener('input', clear)
  }, [error, field])

  // The time, while it records; at two minutes it stops by itself.
  useEffect(() => {
    if (state !== 'recording') return
    const tick = window.setInterval(() => {
      const since = recorder.current?.startedAt()
      if (since === undefined) return
      const ms = performance.now() - since
      setElapsed(ms)
      if (ms >= MAX_RECORDING_MS) void finish(false)
    }, 200)
    return () => window.clearInterval(tick)
  }, [state])

  // While it records, sending turns it into text and sends; while that's on its way, sending
  // waits for it. Escape throws either away.
  useEffect(() => {
    const box = form.current
    if (state === 'idle' || !box) return
    const onSubmit = (e: SubmitEvent) => {
      e.preventDefault()
      e.stopPropagation()
      if (now.current === 'recording') void finish(true)
      else sendAfter.current = true
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      cancel()
    }
    box.addEventListener('submit', onSubmit)
    window.addEventListener('keydown', onKey)
    return () => {
      box.removeEventListener('submit', onSubmit)
      window.removeEventListener('keydown', onKey)
    }
  }, [state])

  const note = error && (
    <p className="yl-chat__note f-composer-note" role="alert">
      {error}
    </p>
  )

  if (state === 'idle' || state === 'starting') {
    if (!available || (busy && state === 'idle'))
      return <div className="f-composer-voice">{note}</div>
    return (
      <div className="f-composer-voice">
        {note}
        <button
          type="button"
          className="yl-chat__btn yl-chat__btn--icon yl-tipped"
          aria-label="Dictate"
          disabled={state === 'starting'}
          onClick={() => void start()}
        >
          {state === 'starting' ? <RunningIcon kind="chase" /> : <MicIcon />}
          <Tip label="Dictate" above />
        </button>
      </div>
    )
  }

  if (state === 'transcribing') {
    return (
      <div className="f-composer-voice" data-state="transcribing">
        <span className="f-composer-busy" role="status">
          <RunningIcon kind="chase" />
          Transcribing…
        </span>
        <button
          type="button"
          className="yl-chat__btn yl-chat__btn--icon yl-tipped"
          aria-label="Cancel transcription"
          onClick={cancel}
        >
          <CrossIcon />
          <Tip label="Cancel" keys="Esc" above />
        </button>
      </div>
    )
  }

  return (
    <div className="f-composer-voice" data-state="recording">
      <button
        type="button"
        className="yl-chat__btn yl-chat__btn--icon yl-tipped"
        aria-label="Discard recording"
        onClick={cancel}
      >
        <CrossIcon />
        <Tip label="Discard" keys="Esc" above />
      </button>
      <span className="f-composer-wave" aria-hidden>
        {Array.from({ length: BARS }, (_, at) => {
          const level = levels[levels.length - BARS + at] ?? 0
          return (
            <span
              key={at}
              className="f-composer-wave__bar"
              style={{ '--l': Math.max(0.125, Math.min(1, level)) } as CSSProperties}
            />
          )
        })}
      </span>
      <span className="f-composer-time" role="timer" aria-label="Recording">
        {clock(elapsed)}
      </span>
      <button
        type="button"
        className="yl-chat__btn yl-chat__btn--icon yl-tipped"
        aria-label="Stop and transcribe"
        onClick={() => void finish(false)}
      >
        <StopIcon />
        <Tip label="Stop" above />
      </button>
    </div>
  )
}
