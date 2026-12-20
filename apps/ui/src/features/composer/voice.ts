/**
 * Dictation as the window knows it (Voice.tsx): whether the chat box may offer it for an
 * agent, and recordings on their way to text. Answered by the engine (engine/voice/service.ts)
 * from TasteCode's server, which says whether the agent's provider can dictate (only Codex
 * can) and whether its account allows it.
 *
 * As the classic client did, the last answer for an agent stands in until the next one comes
 * (the server's check can take seconds on a busy machine), kept on this machine; an agent is
 * asked again when the box comes to it, at most once a minute. Without a server to ask (a
 * plain browser with no engine) there's no dictation.
 */
import { useSyncExternalStore } from 'react'
import { host } from '../../host'
import { canRecord } from '../../voice-recorder'

// Holds the window's state: a hot update would start it over empty and never ask again.
if (import.meta.hot) import.meta.hot.accept(() => location.reload())

/**
 * Whether this build offers dictation at all. Not in v1 (the owner, 20 Dec: audio prompting is
 * taken out until it works as well as the rest): no microphone in the chat box. The code stays;
 * a build made with VITE_DICTATION=1 offers it again.
 */
export const DICTATION_IN_BUILD = import.meta.env.VITE_DICTATION === '1'

const KEY = 'yolren.voice'
const AGAIN_MS = 60_000

function load(): Record<string, boolean> {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? '{}') as unknown
    if (!saved || typeof saved !== 'object') return {}
    return Object.fromEntries(
      Object.entries(saved).filter(
        (entry): entry is [string, boolean] => typeof entry[1] === 'boolean',
      ),
    )
  } catch {
    return {}
  }
}

let available = load()
const askedAt = new Map<string, number>()
const listeners = new Set<() => void>()
/** Recordings on their way to text, by id. */
const waiting = new Map<
  string,
  { resolve: (text: string) => void; reject: (error: Error) => void }
>()

if (host.engine) {
  host.on((message) => {
    if (message.type === 'voice.status') {
      if (available[message.agent] === message.available) return
      available = { ...available, [message.agent]: message.available }
      try {
        localStorage.setItem(KEY, JSON.stringify(available))
      } catch {
        // Not kept: it's asked again next time.
      }
      for (const listener of listeners) listener()
    } else if (message.type === 'voice.text') {
      const asked = waiting.get(message.id)
      if (!asked) return
      waiting.delete(message.id)
      if (message.error !== undefined) asked.reject(new Error(message.error))
      else asked.resolve(message.text ?? '')
    }
  })
}

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}

/** Asks whether an agent can dictate, unless it was asked a moment ago. */
export function checkVoice(agent: string) {
  if (!host.engine || !agent || !canRecord()) return
  if (Date.now() - (askedAt.get(agent) ?? -Infinity) < AGAIN_MS) return
  askedAt.set(agent, Date.now())
  host.send({ type: 'voice.check', agent })
}

/** Whether the box offers dictation for an agent, as last said. */
export const useVoiceAvailable = (agent: string | null) =>
  useSyncExternalStore(
    subscribe,
    () => host.engine && canRecord() && agent !== null && available[agent] === true,
  )

/** Sends a recording to be turned into text: its id (to cancel it) and the text to come. */
export function transcribe(audio: string, durationMs: number) {
  const id = crypto.randomUUID()
  const text = new Promise<string>((resolve, reject) => waiting.set(id, { resolve, reject }))
  host.send({ type: 'voice.transcribe', id, audio, durationMs })
  return { id, text }
}

/** Drops a recording on its way to text: its text never comes. */
export function cancelTranscription(id: string) {
  if (!waiting.delete(id)) return
  host.send({ type: 'voice.cancel', id })
}
