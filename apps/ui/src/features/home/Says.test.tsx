// @vitest-environment happy-dom
import { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const agents = vi.hoisted(() => {
  const agent = {
    ...{ id: 'claude-code', name: 'Claude Code', installed: true, active: 'own', chosen: 'own' },
    accounts: [{ id: 'own', builtIn: true, signedIn: true, limits: [], standing: 'ready' }],
    models: [{ id: 'opus', name: 'Opus', efforts: ['medium'], default: true }],
  }
  return { now: { known: true, complete: true, agents: [agent] } }
})
vi.mock('../../agents', () => ({
  agentsNow: () => agents.now,
  useAgents: () => agents.now,
  logoFor: () => '',
}))
vi.mock('../../running', () => ({ drawRunning: () => () => {} }))
const store = vi.hoisted(() => ({ chat: {} as unknown, asked: [] as string[] }))
vi.mock('../../chat/store', () => ({
  sendMessage: (_: null, parts: { text: string }[]) => {
    store.asked.push(parts[0]!.text)
    return 'a chat'
  },
  chatNow: () => store.chat,
  openChat: () => {},
  answerAsk: () => {},
  deleteChat: () => {},
  stopChat: () => {},
}))

const { Says, SUGGEST_FORM } = await import('./Says')
const { face, MOST_PHRASES, setFace, useFace } = await import('./face')
const { stopSuggesting, readSuggesting } = await import('./suggest')

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let host: HTMLElement
const onSay = vi.fn<(nth: number) => void>()
function Panel() {
  const { words } = useFace()
  const [about, setAbout] = useState<string | null>(null)
  return <Says words={words} about={about} onAbout={setAbout} onSay={onSay} />
}
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
  store.chat = {}
  store.asked.length = 0
  onSay.mockClear()
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  setFace({ face: 'braces', words: ['one', 'two'] })
  await act(async () => root.render(<Panel />))
})
afterEach(async () => {
  await act(async () => {
    stopSuggesting()
    readSuggesting()
    root.unmount()
  })
  host.remove()
  vi.useRealTimers()
})

const $ = <T extends HTMLElement>(selector: string) => host.querySelector<T>(selector)!
const click = (selector: string) => act(async () => $(selector).click())
const chips = () => [...host.querySelectorAll<HTMLInputElement>('.f-say[data-row] input')]
const says = () => chips().map((one) => one.value)
const write = (text: string) =>
  act(async () => {
    const input = $<HTMLInputElement>(`#${SUGGEST_FORM} input`)
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, text)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
const send = () => act(async () => $<HTMLFormElement>(`#${SUGGEST_FORM}`).requestSubmit())
const answers = async (text: string, turn: Record<string, unknown> = {}) => {
  store.chat = {
    data: {
      loaded: true,
      items: [
        { kind: 'user' },
        { kind: 'text', text },
        { kind: 'turn', id: 'turn', state: 'done', ...turn },
      ],
    },
  }
  await act(async () => vi.advanceTimersByTime(800))
}

// "i should lowk be able to get my agent to add em here".
describe('your agent’s phrases', () => {
  it('are asked for beside Add, say who thinks of them, and come in as chips', async () => {
    const first = chips()[0]
    await click('.f-says__suggest')
    expect($('.f-who').textContent).toBe('Opus')
    await write('about space.')
    await send()
    expect(store.asked[0]).toContain('page, about space. They')
    expect($('.f-says__asks').textContent).toBe('Opus is thinking of someStop')
    await answers('```text\ndock gently\nquiet orbit\n```')
    expect(says()).toEqual(['one', 'two', 'dock gently', 'quiet orbit'])
    // What was there is still the same chip, and the first new one is what the face says.
    expect(chips()[0]).toBe(first)
    expect(onSay).toHaveBeenLastCalledWith(2)
    await click('.f-say[data-row]:nth-of-type(3) .f-corner')
    expect(face().words).toEqual(['one', 'two', 'quiet orbit'])
  })

  it('can be stopped, and say why none came until one goes on', async () => {
    await click('.f-says__suggest')
    await send()
    await click('.f-says__asks .f-act')
    expect($('.f-says__asks')).toBeNull()
    expect($('.f-says__note')).toBeNull()
    await click('.f-says__suggest')
    await send()
    await answers('', { state: 'failed', error: 'Out of credit.' })
    expect($('.f-says__note').textContent).toBe('That didn’t work. Out of credit.')
    expect(says()).toEqual(['one', 'two'])
    await click('.f-says__suggest')
    expect($('.f-says__note')).toBeNull()
  })

  it('are not offered where the list is full, which says so', async () => {
    await click('.f-says__suggest')
    await act(async () =>
      setFace({ words: Array.from({ length: MOST_PHRASES }, (_, i) => `phrase ${i}`) }),
    )
    expect(host.querySelector('.f-says__add, .f-about')).toBeNull()
    expect($('.f-says__note').textContent).toBe('The list is full. Remove one to add another.')
    await click('.f-say .f-corner')
    expect($('.f-says__suggest, .f-about')).not.toBeNull()
    expect($('.f-says__note')).toBeNull()
  })
})
