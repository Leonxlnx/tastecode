// @vitest-environment happy-dom
import type { Agent, ChatInfo, ChatSummary } from '@yolren/contracts'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// React's act() outside a test renderer.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const heard = vi.hoisted(() => new Set<(message: unknown) => void>())
const sent = vi.hoisted((): { type: string }[] => [])

vi.mock('../../host', async (original) => ({
  ...(await original<typeof import('../../host')>()),
  host: {
    available: true,
    engine: false,
    demo: false,
    send: (message: { type: string }) => void sent.push(message),
    on: (listener: (message: unknown) => void) => {
      heard.add(listener)
      return () => heard.delete(listener)
    },
  },
}))
vi.mock('../../running', () => ({ drawRunning: () => () => {} }))
vi.mock('../../Tip', () => ({ Tip: () => null }))

const { Composer } = await import('../../Composer')

const account = { id: 'default', builtIn: true, signedIn: true, limits: [], standing: 'ready' }
const agent = {
  id: 'claude',
  name: 'Claude Code',
  logo: 'anthropic',
  installed: true,
  active: 'default',
  chosen: 'default',
  accounts: [account],
  models: [
    { id: 'opus', name: 'Opus', default: true, efforts: ['low', 'high', 'very_high'] },
    { id: 'sonnet-5', name: 'Sonnet 5', efforts: [] },
    { id: 'sonnet-4', name: 'Sonnet 4', efforts: [] },
  ],
  modes: ['ask', 'auto', 'full'],
} as Agent
const other = {
  ...agent,
  id: 'codex',
  name: 'Codex',
  models: [{ id: 'gpt-5.6-sol', name: 'GPT-5.6 Sol', default: true, efforts: [] }],
} as Agent
const summary: ChatSummary = {
  id: 'chat-1',
  title: 'A chat',
  cwd: '',
  agent: 'claude',
  created: 1,
  updated: 1,
  state: 'idle',
  unread: false,
}
const info = {
  setup: { agent: 'claude', model: 'opus', effort: 'high', mode: 'ask' },
  tasks: [],
  files: [],
  turns: 1,
  worked: 0,
  tokens: { in: 0, out: 0, cached: 0 },
  cost: 0,
} as ChatInfo

let root: Root
let host: HTMLElement
const realExec = document.execCommand

beforeEach(() => {
  sent.length = 0
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  // happy-dom has no editing commands: insertText puts the words at the end of the focused field.
  document.execCommand = ((command: string, _ui: boolean, text?: string) => {
    const field = document.activeElement as HTMLElement | null
    if (command !== 'insertText' || !field) return false
    field.append(document.createTextNode(text ?? ''))
    field.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText' }))
    return true
  }) as typeof document.execCommand
})

afterEach(async () => {
  // Words left in the box are kept as the chat's draft, and the next case would find them.
  await act(async () => {
    field().replaceChildren()
    field().dispatchEvent(new Event('input', { bubbles: true }))
  })
  await act(async () => root.unmount())
  localStorage.clear()
  host.remove()
  document.execCommand = realExec
})

const render = () => act(async () => root.render(<Composer chat={summary} info={info} />))
const hear = (agents: Agent[]) =>
  act(async () => {
    for (const listener of heard) listener({ type: 'agents.state', complete: true, agents })
    for (let i = 0; i < 20; i += 1) await Promise.resolve()
  })
const draw = async (agents = [agent]) => {
  await render()
  await hear(agents)
}
const field = () => host.querySelector<HTMLElement>('.yl-chat__field')!
const press = async (key: string) => {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })
  await act(async () => {
    field().dispatchEvent(event)
  })
  return event
}

const typeIn = async (words: string) => {
  await act(async () => {
    field().focus()
    field().append(document.createTextNode(words))
    // The caret is after what was typed, as it is while typing.
    document.getSelection()?.collapse(field().lastChild, words.length)
    field().dispatchEvent(new Event('input', { bubbles: true }))
  })
}
const modelButton = () => host.querySelector<HTMLElement>('[aria-label^="Model:"]')!

// First: the agents, once heard from, stay known for the rest of this file.
describe('a command given before the agents have answered', () => {
  // It said that no such model exists, and named an empty list of levels.
  it.each(['/model sonnet-5', '/effort high'])(
    'keeps %s and says they are loading',
    async (typed) => {
      await render()
      await typeIn(typed)
      await press('Enter')
      expect(field().textContent).toBe(typed)
      expect(note()).toBe('The agents are still loading. Try again in a moment.')
    },
  )

  it('runs it on the next Enter once they have', async () => {
    await render()
    await typeIn('/model sonnet-5')
    await press('Enter')
    await hear([agent])
    await press('Enter')
    expect(field().textContent).toBe('')
    expect(note()).toBeNull()
    expect(setups()).toHaveLength(1)
  })
})

// The other agents are waited for only so long: a slow one is then there without its models.
describe('a command for an agent whose models are not known', () => {
  // It said that the agent has no such model.
  it('keeps the words and says they are loading while they are read', async () => {
    await draw([{ ...agent, models: [], modelsState: 'loading' }])
    await typeIn('/model sonnet-5')
    await press('Enter')
    expect(field().textContent).toBe('/model sonnet-5')
    expect(note()).toBe('The agents are still loading. Try again in a moment.')
  })

  it('opens the picker when it could not list them', async () => {
    await draw([{ ...agent, models: [], modelsState: 'failed' }, other])
    await typeIn('/model sonnet-5')
    await press('Enter')
    expect(note() ?? '').not.toContain('no model called')
    expect(modelButton().getAttribute('aria-expanded')).toBe('true')
  })
})

describe('/model in the chat box', () => {
  it('opens the model picker when no model is named', async () => {
    await draw()
    expect(modelButton().getAttribute('aria-expanded')).toBeNull()
    await typeIn('/model ')
    await press('Enter')
    expect(modelButton().getAttribute('aria-expanded')).toBe('true')
    // The command is spent: nothing is left in the box.
    expect(field().textContent).toBe('')
  })

  it('leaves the picker shut when a model is named', async () => {
    await draw()
    await typeIn('/model opus')
    await press('Enter')
    expect(modelButton().getAttribute('aria-expanded')).toBeNull()
  })
})

const note = () => host.querySelector('.yl-chat__note')?.textContent ?? null
const messages = () => sent.filter((one) => one.type === 'chat.send')
const setups = () => sent.filter((one) => one.type === 'chat.setup')

describe('a command that names nothing there is', () => {
  // The box was cleared as if it had worked, and the next message ran on the old model.
  it('keeps the words and says that the agent has no model of that name', async () => {
    await draw()
    await typeIn('/model opuss')
    await press('Enter')
    expect(field().textContent).toBe('/model opuss')
    expect(note()).toBe('Claude Code has no model called “opuss”. Type /model to see them all.')
    expect(messages()).toEqual([])
    expect(setups()).toEqual([])
    // Typing on takes the note away.
    await typeIn(' ')
    expect(note()).toBeNull()
  })

  it('speaks only of the agent in use for a model that another one has', async () => {
    await draw([agent, other])
    await typeIn('/model gpt-5.6-sol')
    await press('Enter')
    expect(field().textContent).toBe('/model gpt-5.6-sol')
    expect(note()).toBe(
      'Claude Code has no model called “gpt-5.6-sol”. Type /model to see them all.',
    )
    expect(setups()).toEqual([])
  })

  it('opens the picker when no agent is there to have models', async () => {
    await draw([])
    await typeIn('/model sonnet-5')
    await press('Enter')
    expect(field().textContent).toBe('')
    expect(note() ?? '').not.toContain('no model called')
    expect(modelButton().getAttribute('aria-expanded')).toBe('true')
  })

  it('says when several models fit', async () => {
    await draw()
    await typeIn('/model sonnet')
    await press('Enter')
    expect(field().textContent).toBe('/model sonnet')
    expect(note()).toBe('“sonnet” fits more than one model. Type /model to see them all.')
  })

  it('names the levels for an effort the model does not have, and takes one by its shown name', async () => {
    await draw()
    await typeIn('/effort huge')
    await press('Enter')
    expect(field().textContent).toBe('/effort huge')
    expect(note()).toBe('Opus has no “huge” level. Its levels: Low, High, Very High.')
    await act(async () => field().replaceChildren())
    await typeIn('/effort Very High')
    await press('Enter')
    expect(field().textContent).toBe('')
    expect(note()).toBeNull()
    expect(setups()).toEqual([expect.objectContaining({ setup: { effort: 'very_high' } })])
  })

  it('neither sends nor cuts a message it stands at the end of, until Enter again', async () => {
    await draw()
    await typeIn('What does the agent do with /effort then')
    await press('Enter')
    expect(field().textContent).toBe('What does the agent do with /effort then')
    expect(note()).toContain('Opus has no “then” level.')
    expect(messages()).toEqual([])
    await press('Enter')
    await act(async () => {
      for (let i = 0; i < 20; i += 1) await Promise.resolve()
    })
    expect(field().textContent).toBe('')
    expect(messages()).toHaveLength(1)
  })
})
