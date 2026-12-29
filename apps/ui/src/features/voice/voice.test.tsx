// @vitest-environment happy-dom
import type { Agent, ChatInfo, ChatSummary } from '@yolren/contracts'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// React's act() outside a test renderer.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

/** The host the window's stores listen to: what it hears is handed to it here. */
const heard = vi.hoisted(() => new Set<(message: unknown) => void>())
const sent = vi.hoisted(() => [] as { type: string; [key: string]: unknown }[])
/** The next recording: its sound, or none when nothing came through. */
const clip = vi.hoisted(() => ({ next: null as { wav: ArrayBuffer; durationMs: number } | null }))

vi.mock('../../host', async (original) => ({
  ...(await original<typeof import('../../host')>()),
  host: {
    available: true,
    engine: false,
    demo: false,
    send: (message: { type: string }) => sent.push(message),
    on: (listener: (message: unknown) => void) => {
      heard.add(listener)
      return () => heard.delete(listener)
    },
  },
}))
vi.mock('../../running', () => ({ drawRunning: () => () => {} }))
vi.mock('../../Tip', () => ({ Tip: () => null }))
vi.mock('../../voice-recorder', async (original) => ({
  ...(await original<typeof import('../../voice-recorder')>()),
  canRecord: () => true,
  createRecorder: () => ({
    start: async () => {},
    stop: async () => clip.next ?? undefined,
    cancel: async () => {},
    startedAt: () => performance.now(),
  }),
}))

// A chip grows in (message.ts); there is no motion here to wait for.
HTMLElement.prototype.animate = () =>
  ({ finished: Promise.resolve(), cancel: () => {} }) as unknown as Animation

const { Composer } = await import('../../Composer')
const { wav } = await import('../../voice-recorder')
const { setVoiceMessages } = await import('./setting')
const { barsFor, levelsOf } = await import('./recordings')
const { VoiceMessage } = await import('./VoiceMessage')

const tell = async (message: unknown) => {
  await act(async () => {
    for (const listener of heard) listener(message)
    // The agents store draws the agents' marks before it takes their state.
    for (let i = 0; i < 10; i += 1) await Promise.resolve()
  })
}

const agent = {
  id: 'codex',
  name: 'Codex',
  installed: true,
  active: 'default',
  chosen: 'default',
  accounts: [{ id: 'default', builtIn: true, signedIn: true, limits: [], standing: 'ready' }],
  models: [
    { id: 'astra', name: 'Astra', default: true, efforts: ['high'], audio: true },
    { id: 'sol', name: 'Sol', efforts: ['high'] },
  ],
} as Agent

/** A chat of its own for each test: what is left in a box stays with its chat. */
let chat = 0
const summary = (state: ChatSummary['state']): ChatSummary => ({
  id: `chat-${chat}`,
  title: 'A chat',
  cwd: '',
  agent: 'codex',
  created: 1,
  updated: 1,
  state,
  unread: false,
})
const info = (model: string) =>
  ({
    setup: { agent: 'codex', model, effort: 'high', mode: 'ask' },
    tasks: [],
    files: [],
    turns: 1,
    worked: 0,
    tokens: { in: 0, out: 0, cached: 0 },
    cost: 0,
  }) as unknown as ChatInfo

let root: Root
let page: HTMLElement
const button = (label: string) => page.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)
const press = async (label: string) => {
  await act(async () => {
    button(label)!.click()
    await new Promise((resolve) => setTimeout(resolve, 20))
  })
}
const draw = async (model: string, state: ChatSummary['state'] = 'idle') => {
  await act(async () => root.render(<Composer chat={summary(state)} info={info(model)} />))
  await tell({ type: 'agents.state', agents: [agent] })
}
const messages = () => sent.filter((message) => message.type === 'chat.send')
/** A message goes once its files were read. */
const goes = () => act(async () => vi.waitFor(() => expect(messages()).toHaveLength(1)))

beforeEach(() => {
  chat += 1
  sent.length = 0
  localStorage.clear()
  setVoiceMessages(true)
  clip.next = { wav: wav(new Float32Array(76_800).fill(0.5), 24_000), durationMs: 3_200 }
  page = document.createElement('div')
  document.body.append(page)
  root = createRoot(page)
})
afterEach(async () => {
  await act(async () => root.unmount())
  page.remove()
})

describe('the microphone in the chat box', () => {
  it('is there for a model that hears, unless voice messages are turned off', async () => {
    await draw('astra')
    expect(button('Record a voice message')).not.toBeNull()
    await act(async () => setVoiceMessages(false))
    expect(button('Record a voice message')).toBeNull()
  })

  it('is not there for a model that does not hear', async () => {
    await draw('sol')
    expect(button('Record a voice message')).toBeNull()
  })

  it('sends what is being recorded with Send, with nothing written', async () => {
    await draw('astra')
    expect(button('Send')!.disabled).toBe(true)
    await press('Record a voice message')
    expect(button('Send')!.disabled).toBe(false)
    await press('Send')
    await goes()
    const [part] = messages()[0]!['parts'] as { file: { name: string; voice: string } }[]
    expect(part!.file.name).toBe('voice-message-3200ms.wav')
    expect(atob(part!.file.voice).slice(0, 4)).toBe('RIFF')
    // The box is ready for the next.
    expect(button('Record a voice message')).not.toBeNull()
    expect(page.querySelector('.yl-inline')).toBeNull()
  })

  it('puts it in the box with Stop, to send with words', async () => {
    await draw('astra')
    await press('Record a voice message')
    await press('Stop recording')
    expect(messages()).toHaveLength(0)
    expect(page.querySelector('.yl-inline__name')?.textContent).toBe('Voice message 0:03')
  })

  it('records while the agent works too, with Send in place of Stop', async () => {
    await draw('astra', 'running')
    expect(button('Stop')).not.toBeNull()
    await press('Record a voice message')
    expect(button('Stop')).toBeNull()
    await press('Send')
    await goes()
  })

  it('sends nothing when it is discarded or no sound came through', async () => {
    await draw('astra')
    await press('Record a voice message')
    await press('Discard recording')
    clip.next = null
    await press('Record a voice message')
    await press('Send')
    expect(page.querySelector('.f-composer-note')?.textContent).toMatch(/No sound came through/)
    expect(messages()).toHaveLength(0)
  })

  it('says so when another model is picked that does not hear what is in the box', async () => {
    await draw('astra')
    await press('Record a voice message')
    await press('Stop recording')
    expect(page.querySelector('.yl-chat__note')).toBeNull()
    await act(async () => root.render(<Composer chat={summary('idle')} info={info('sol')} />))
    expect(page.querySelector('.yl-chat__note')?.textContent).toBe(
      'Sol can’t listen to voice messages. It gets the recording as a file.',
    )
  })
})

describe('a voice message in a chat', () => {
  it('has its length from its name, and is wider the longer it is', async () => {
    await act(async () =>
      root.render(<VoiceMessage chat="chat-1" file="voice-message-65400ms.wav" path={undefined} />),
    )
    expect(page.querySelector('.f-voice__time')?.textContent).toBe('1:05')
    // Its sound isn't there: nothing to play yet.
    expect(button('Play voice message, 1:05')!.disabled).toBe(true)
    expect(barsFor(1_000)).toBeLessThan(barsFor(30_000))
    expect(barsFor(60_000)).toBe(barsFor(120_000))
  })

  it('is drawn as loud as it was, against its loudest, and flat where it was silent', () => {
    const sound = new Float32Array(400)
    sound.fill(0.25, 100, 200)
    sound.fill(0.5, 200, 300)
    const levels = levelsOf(wav(sound, 24_000), 4)
    expect(levels[0]).toBe(0)
    expect(levels[1]).toBeCloseTo(0.5, 2)
    expect(levels[2]).toBe(1)
    expect(levels[3]).toBe(0)
    expect(levelsOf(wav(new Float32Array(400), 24_000), 4)).toEqual([0, 0, 0, 0])
  })
})
