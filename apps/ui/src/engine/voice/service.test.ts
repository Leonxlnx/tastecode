import type { HostMessage } from '@yolren/contracts'
import { describe, expect, it } from 'vitest'
// The classic client's fake transport: it checks every request and answer against the real
// protocol, so what these tests feed the engine is what the server could send.
import { TestTransport, type TestRequestResolver } from '../../../../web/src/test-transport.js'
import { createConnection } from '../core/connection'
import { createVoiceService } from './service'

const UUID = '6f9619ff-8b86-4011-b42d-00c04fc964ff'
const SECOND = '7f9619ff-8b86-4011-b42d-00c04fc964ff'

function setup(resolver: TestRequestResolver) {
  const transport = new TestTransport(resolver)
  const connection = createConnection(transport)
  const said: HostMessage[] = []
  const ids = [UUID, SECOND]
  const voice = createVoiceService({
    connection,
    emit: (message) => said.push(message),
    newId: () => ids.shift()!,
  })
  connection.connect()
  return { transport, voice, said, requests: () => transport.requests }
}

const settle = async () => {
  for (let i = 0; i < 8; i += 1) await Promise.resolve()
}

describe('dictation in the engine', () => {
  it('asks the server about the provider the agent runs on', async () => {
    const t = setup((method, params) => {
      if (method === 'voice.status')
        return (params as { provider: string }).provider === 'codex'
          ? { available: true }
          : { available: false, reason: 'provider_unsupported' }
      throw new Error(`unexpected ${method}`)
    })
    t.voice.handle({ type: 'voice.check', agent: 'codex' })
    t.voice.handle({ type: 'voice.check', agent: 'claude' })
    await settle()
    expect(t.requests()).toEqual([
      { method: 'voice.status', params: { provider: 'codex' } },
      // The interface's own name for Claude Code is the server's provider.
      { method: 'voice.status', params: { provider: 'claude-code' } },
    ])
    expect(t.said).toEqual([
      { type: 'voice.status', agent: 'codex', available: true },
      { type: 'voice.status', agent: 'claude', available: false, reason: 'provider_unsupported' },
    ])
  })

  it('passes on why dictation is off, and says off when the server cannot say', async () => {
    let fail = false
    const t = setup((method) => {
      if (method !== 'voice.status') throw new Error(`unexpected ${method}`)
      if (fail) throw new Error('unknown method voice.status')
      return { available: false, reason: 'sign_in_required' }
    })
    t.voice.handle({ type: 'voice.check', agent: 'codex' })
    await settle()
    fail = true
    t.voice.handle({ type: 'voice.check', agent: 'codex' })
    await settle()
    expect(t.said).toEqual([
      { type: 'voice.status', agent: 'codex', available: false, reason: 'sign_in_required' },
      { type: 'voice.status', agent: 'codex', available: false },
    ])
  })

  it('never asks about an API connection', async () => {
    const t = setup((method) => {
      throw new Error(`unexpected ${method}`)
    })
    t.voice.handle({ type: 'voice.check', agent: 'api:work' })
    await settle()
    expect(t.requests()).toEqual([])
    expect(t.said).toEqual([
      { type: 'voice.status', agent: 'api:work', available: false, reason: 'provider_unsupported' },
    ])
  })

  it('sends a recording to Codex under a request id of its own and answers with the text', async () => {
    const t = setup((method) => {
      if (method === 'voice.transcribe') return { text: 'make the header darker' }
      throw new Error(`unexpected ${method}`)
    })
    t.voice.handle({ type: 'voice.transcribe', id: 'rec-1', audio: 'UklGRg==', durationMs: 1234.4 })
    await settle()
    expect(t.requests()).toEqual([
      {
        method: 'voice.transcribe',
        params: {
          requestId: UUID,
          provider: 'codex',
          audioBase64: 'UklGRg==',
          mimeType: 'audio/wav',
          sampleRateHz: 24_000,
          durationMs: 1234,
        },
      },
    ])
    expect(t.said).toEqual([{ type: 'voice.text', id: 'rec-1', text: 'make the header darker' }])
  })

  it('keeps a recording within the server’s two minutes', async () => {
    const t = setup(() => ({ text: '' }))
    t.voice.handle({ type: 'voice.transcribe', id: 'long', audio: 'AA==', durationMs: 130_000 })
    t.voice.handle({ type: 'voice.transcribe', id: 'short', audio: 'AA==', durationMs: 0.2 })
    await settle()
    expect(t.requests().map((one) => (one.params as { durationMs: number }).durationMs)).toEqual([
      120_000, 1,
    ])
  })

  it('says why a recording could not be turned into text', async () => {
    const t = setup(() => {
      throw new Error('Sign in to Codex to dictate.')
    })
    t.voice.handle({ type: 'voice.transcribe', id: 'rec-1', audio: 'AA==', durationMs: 900 })
    await settle()
    expect(t.said).toEqual([
      { type: 'voice.text', id: 'rec-1', error: 'Sign in to Codex to dictate.' },
    ])
  })

  it('cancels the request under way and drops its answer', async () => {
    let answer: (value: { text: string }) => void = () => undefined
    const t = setup((method) => {
      if (method === 'voice.transcribe') return new Promise((resolve) => (answer = resolve))
      if (method === 'voice.cancel') return {}
      throw new Error(`unexpected ${method}`)
    })
    t.voice.handle({ type: 'voice.transcribe', id: 'rec-1', audio: 'AA==', durationMs: 900 })
    await settle()
    t.voice.handle({ type: 'voice.cancel', id: 'rec-1' })
    answer({ text: 'too late' })
    await settle()
    expect(t.requests().map((one) => one.method)).toEqual(['voice.transcribe', 'voice.cancel'])
    expect(t.requests()[1]!.params).toEqual({ requestId: UUID })
    expect(t.said).toEqual([])
    // Nothing to cancel twice, or for a recording it never had.
    t.voice.handle({ type: 'voice.cancel', id: 'rec-1' })
    t.voice.handle({ type: 'voice.cancel', id: 'other' })
    await settle()
    expect(t.requests()).toHaveLength(2)
  })
})
