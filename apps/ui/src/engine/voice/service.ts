/**
 * Dictation, answered from TasteCode's server (`voice.*` there): whether the chat box may
 * offer it for an agent, and turning a recording into text.
 *
 * As the classic client did (apps/web `App.tsx`, `voice.status` and `transcribeVoice`): the
 * server is asked about the provider the chat runs on, and says whether that provider can
 * dictate (only Codex can) and whether its account allows it; a recording always goes to
 * Codex's transcription, the one place a provider is named on purpose (AGENTS.md). The
 * window names a recording by an id of its own; the server's request id is made here (it
 * must be a UUID), so a cancel reaches the request under way. An answer to a cancelled
 * recording is dropped.
 */
import type { ClientMessage, VoiceStatus } from '@yolren/contracts'
import { parseSourceId } from '../core/sources'
import type { Connection, Emit } from '../core/types'

export type VoiceClientMessage = Extract<
  ClientMessage,
  { type: 'voice.check' | 'voice.transcribe' | 'voice.cancel' }
>

/** The server's limit on a recording, and its rate (`voice.transcribe`'s schema). */
const MAX_MS = 120_000
const SAMPLE_RATE = 24_000

const words = (error: unknown) => (error instanceof Error ? error.message : String(error))

export function createVoiceService(deps: {
  connection: Connection
  emit: Emit
  newId?: () => string
}): { handle(message: VoiceClientMessage): void } {
  const { connection, emit } = deps
  const newId = deps.newId ?? (() => crypto.randomUUID())
  /** The window's id of each recording being turned into text, to the server's. */
  const running = new Map<string, string>()

  async function check(agent: string) {
    const ref = parseSourceId(agent)
    const unsupported: VoiceStatus = { agent, available: false, reason: 'provider_unsupported' }
    // An API connection has no account of its own to dictate with.
    if (!ref || ref.connectionId) return emit({ type: 'voice.status', ...unsupported })
    try {
      const status = await connection.request('voice.status', { provider: ref.provider })
      emit({
        type: 'voice.status',
        agent,
        available: status.available,
        ...(status.reason ? { reason: status.reason } : {}),
      })
    } catch {
      // A server that can't say (or has no such method): no dictation.
      emit({ type: 'voice.status', agent, available: false })
    }
  }

  async function transcribe(message: Extract<VoiceClientMessage, { type: 'voice.transcribe' }>) {
    const { id } = message
    const requestId = newId()
    running.set(id, requestId)
    const still = () => running.get(id) === requestId
    try {
      const { text } = await connection.request('voice.transcribe', {
        requestId,
        provider: 'codex',
        audioBase64: message.audio,
        mimeType: 'audio/wav',
        sampleRateHz: SAMPLE_RATE,
        durationMs: Math.min(MAX_MS, Math.max(1, Math.round(message.durationMs))),
      })
      if (still()) emit({ type: 'voice.text', id, text })
    } catch (error) {
      if (still()) emit({ type: 'voice.text', id, error: words(error) })
    } finally {
      if (still()) running.delete(id)
    }
  }

  function cancel(id: string) {
    const requestId = running.get(id)
    if (!requestId) return
    running.delete(id)
    void connection.request('voice.cancel', { requestId }).catch(() => undefined)
  }

  return {
    handle(message) {
      if (message.type === 'voice.check') void check(String(message.agent))
      else if (message.type === 'voice.transcribe') void transcribe(message)
      else if (message.type === 'voice.cancel') cancel(message.id)
    },
  }
}
