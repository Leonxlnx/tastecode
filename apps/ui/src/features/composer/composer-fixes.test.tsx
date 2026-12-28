// @vitest-environment happy-dom
import type { Agent, ChatInfo, ChatSummary, ClientMessage } from '@yolren/contracts'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const heard = vi.hoisted(() => new Set<(message: unknown) => void>())
const sent = vi.hoisted(() => [] as ClientMessage[])
const parallelState = vi.hoisted(() => ({
  on: true,
  starts: true,
  calls: [] as { rest: string; cwd: string }[],
}))

vi.mock('../../host', async (original) => ({
  ...(await original<typeof import('../../host')>()),
  host: {
    available: true,
    engine: false,
    demo: false,
    send: (message: ClientMessage) => sent.push(message),
    on: (listener: (message: unknown) => void) => {
      heard.add(listener)
      return () => heard.delete(listener)
    },
  },
  listAllFiles: async () => ({
    files: ['src/app.ts', 'docs/my guide.md'],
    truncated: false,
  }),
}))

vi.mock('../parallel/parallel', async (original) => ({
  ...(await original<typeof import('../parallel/parallel')>()),
  useParallelEnabled: () => parallelState.on,
  runParallel: async (rest: string, here: { cwd: string; onStarted?: () => void }) => {
    parallelState.calls.push({ rest, cwd: here.cwd })
    if (!parallelState.starts) return 'Those runs could not start.'
    here.onStarted?.()
    return '3 runs started.'
  },
}))
vi.mock('../../running', () => ({ drawRunning: () => () => {} }))
vi.mock('../../Tip', () => ({ Tip: () => null }))

const { Composer } = await import('../../Composer')
const { loadChoices, saveChoices } = await import('../../chat/outgoing')
const { boxes } = await import('../drafts/kept')
const { takeBack } = await import('../answers/drafts')
const { PARALLEL_NO_FILES } = await import('../../chat/composerNote')

const claude = {
  id: 'claude',
  name: 'Claude Code',
  logo: 'anthropic',
  installed: true,
  active: 'default',
  chosen: 'default',
  can: { plan: true },
  accounts: [{ id: 'default', builtIn: true, signedIn: true, limits: [], standing: 'ready' }],
  models: [
    { id: 'opus', name: 'Opus', default: true, efforts: ['low', 'medium', 'high'] },
    { id: 'sonnet', name: 'Sonnet', efforts: ['low', 'high'] },
  ],
  modes: ['ask', 'auto', 'full'],
} as Agent

const codex = {
  id: 'codex',
  name: 'Codex',
  logo: 'openai',
  installed: true,
  active: 'default',
  chosen: 'default',
  can: { plan: true },
  accounts: [{ id: 'default', builtIn: true, signedIn: true, limits: [], standing: 'ready' }],
  models: [
    { id: 'gpt-5.6-sol', name: 'GPT-5.6 Sol', default: true, efforts: ['low', 'high'] },
    { id: 'gpt-5.6-mini', name: 'GPT-5.6 Mini', efforts: ['low', 'high'] },
  ],
  modes: ['ask', 'auto', 'full'],
} as Agent

const cursor = {
  id: 'cursor',
  name: 'Cursor',
  logo: 'cursor',
  installed: true,
  active: 'default',
  chosen: 'default',
  can: { ask: false },
  accounts: [{ id: 'default', builtIn: true, signedIn: true, limits: [], standing: 'ready' }],
  models: [{ id: 'cursor-1', name: 'Cursor 1', default: true, efforts: ['low', 'medium', 'high'] }],
  modes: ['auto', 'full'],
} as Agent

let seq = 0
const chatOf = (over: Partial<ChatSummary> = {}): ChatSummary => ({
  id: `fix-chat-${++seq}`,
  title: 'Test chat',
  cwd: 'E:/proj',
  agent: 'codex',
  created: 1,
  updated: 1,
  state: 'idle',
  unread: false,
  ...over,
})

const infoOf = (over: Partial<ChatInfo['setup']> = {}): ChatInfo =>
  ({
    setup: { agent: 'codex', model: 'gpt-5.6-sol', effort: 'high', mode: 'ask', ...over },
    tasks: [],
    files: [],
    turns: 1,
    worked: 0,
    tokens: { in: 0, out: 0, cached: 0 },
    cost: 0,
  }) as ChatInfo

let root: Root
let shell: HTMLElement
const realExec = document.execCommand
const realModify = Selection.prototype.modify

const wait = (ms = 0) => act(async () => await new Promise((resolve) => setTimeout(resolve, ms)))
const tell = (message: unknown) =>
  act(async () => {
    for (const listener of heard) listener(message)
    for (let i = 0; i < 10; i++) await Promise.resolve()
  })

const field = () => shell.querySelector<HTMLElement>('.yl-chat__field')!
const note = () => shell.querySelector('.yl-chat__note')?.textContent ?? ''
const chips = () => [...field().querySelectorAll<HTMLElement>('.yl-inline')]
const messages = () => sent.filter((one) => one.type === 'chat.send')
const setups = () => sent.filter((one) => one.type === 'chat.setup')
const said = () =>
  messages().map((one) => one.parts.map((part) => ('text' in part ? part.text : '[]')).join(''))

const caret = (at: number) =>
  act(async () => {
    const f = field()
    const range = document.createRange()
    range.setStart(f.firstChild!, at)
    range.collapse(true)
    getSelection()!.removeAllRanges()
    getSelection()!.addRange(range)
    document.dispatchEvent(new Event('selectionchange'))
  })

async function type(words: string) {
  const f = field()
  f.focus()
  f.textContent = words
  if (words) await caret(words.length)
  await act(async () => f.dispatchEvent(new InputEvent('input', { bubbles: true })))
  await wait()
}

async function press(key: string, more: KeyboardEventInit = {}) {
  await act(async () =>
    field().dispatchEvent(
      new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...more }),
    ),
  )
  await wait()
}

async function paste(files: File[]) {
  const event = new Event('paste', { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'clipboardData', {
    value: {
      files,
      types: ['Files'],
      getData: () => '',
    },
  })
  await act(async () => field().dispatchEvent(event))
  await wait()
}

const png = (name = 'shot.png') => new File([new Uint8Array(4)], name, { type: 'image/png' })

beforeEach(() => {
  sent.length = 0
  parallelState.on = true
  parallelState.starts = true
  parallelState.calls.length = 0
  localStorage.clear()
  boxes.clear()
  takeBack(null)
  HTMLElement.prototype.checkVisibility = function () {
    return !this.closest('[inert]')
  }
  Element.prototype.animate ??= function () {
    return { finished: Promise.resolve(), cancel() {} } as unknown as Animation
  }
  shell = document.createElement('div')
  shell.className = 'nd'
  document.body.append(shell)
  root = createRoot(shell)
  document.execCommand = ((command: string, _ui: boolean, text?: string) => {
    const range = getSelection()!.getRangeAt(0)
    range.deleteContents()
    if (command === 'insertText' && text) {
      const node = document.createTextNode(text)
      range.insertNode(node)
      range.setStartAfter(node)
      range.collapse(true)
    }
    field().dispatchEvent(new InputEvent('input', { bubbles: true, inputType: command }))
    return true
  }) as typeof document.execCommand
  Selection.prototype.modify = function (this: Selection) {
    const range = this.getRangeAt(0)
    const next = document.createRange()
    next.setStart(range.startContainer, range.startOffset - 1)
    next.setEnd(range.endContainer, range.endOffset)
    this.removeAllRanges()
    this.addRange(next)
  }
})

afterEach(async () => {
  await act(async () => root.unmount())
  shell.remove()
  document.execCommand = realExec
  Selection.prototype.modify = realModify
  delete (HTMLElement.prototype as Partial<HTMLElement>).checkVisibility
})

describe('S011 sending before chat history has loaded', () => {
  it('holds a message when agents are already known and sends with the chat setup once info arrives', async () => {
    const chat = chatOf({ agent: 'codex' })
    await act(async () => root.render(<Composer chat={chat} info={null} />))
    // Roster is already complete with Claude as New chat's default, and Codex also available.
    await tell({ type: 'agents.state', complete: true, agents: [claude, codex] })
    await wait()

    // Model button does not show New chat's Claude Opus placeholder before info arrives.
    const modelBtn = shell.querySelector<HTMLElement>('[aria-label^="Model:"]')!
    expect(modelBtn.textContent).not.toContain('Opus')

    await type('fix the flaky test')
    await press('Enter')
    // Must not send with Claude Opus / New chat defaults!
    expect(messages()).toEqual([])
    expect(setups()).toEqual([])
    expect(field().textContent).toBe('fix the flaky test')

    // Once the Codex chat's info arrives, the held message goes to Codex with its own setup.
    const loaded = infoOf({ agent: 'codex', model: 'gpt-5.6-sol', effort: 'low', mode: 'full' })
    await act(async () => root.render(<Composer chat={chat} info={loaded} />))
    await wait(20)

    expect(messages()).toHaveLength(1)
    expect(messages()[0]).toMatchObject({
      chat: chat.id,
      parts: [{ text: 'fix the flaky test' }],
      setup: { agent: 'codex', model: 'gpt-5.6-sol', effort: 'low', mode: 'full' },
    })
    expect(field().textContent).toBe('')
  })

  it('holds /effort and /model until chat info loads, then applies them to the chat model', async () => {
    const chat = chatOf({ agent: 'codex' })
    await act(async () => root.render(<Composer chat={chat} info={null} />))
    await tell({ type: 'agents.state', complete: true, agents: [claude, codex] })
    await wait()

    await type('/effort low')
    await press('Enter')
    // Held while info is null: neither lost nor applied to New chat's model.
    expect(setups()).toEqual([])
    expect(field().textContent).toBe('/effort low')

    const loaded = infoOf({ agent: 'codex', model: 'gpt-5.6-sol', effort: 'high', mode: 'ask' })
    await act(async () => root.render(<Composer chat={chat} info={loaded} />))
    await wait(20)

    expect(setups()).toEqual([expect.objectContaining({ chat: chat.id, setup: { effort: 'low' } })])
    expect(field().textContent).toBe('')
    expect(messages()).toEqual([])
  })

  it('leaves the access to the chat when another agent is picked before its info loads', async () => {
    // New chat stands at Full access; this chat may well be set to ask first.
    saveChoices({ effort: 'high', mode: 'full', questions: true, wait: null })
    const chat = chatOf({ agent: 'codex' })
    await act(async () => root.render(<Composer chat={chat} info={null} />))
    await tell({ type: 'agents.state', complete: true, agents: [claude, codex] })
    await wait()
    const click = (el: HTMLElement) =>
      act(async () => {
        el.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }))
      })
    await click(shell.querySelector<HTMLElement>('button[aria-label^="Model:"]')!)
    await wait()
    const row = (name: string) =>
      [...document.querySelectorAll<HTMLElement>('.yl-mp [role="option"]')].find(
        (one) => one.querySelector('.yl-dd__label')?.textContent === name,
      )!
    await click(row('Sonnet'))
    await wait()
    expect(setups()).toHaveLength(1)
    expect(setups()[0]).toMatchObject({ setup: { agent: 'claude', model: 'sonnet' } })
    expect(setups()[0]!.setup).not.toHaveProperty('mode')
  })

  it('does not auto-send a held prompt when the chat history read fails', async () => {
    const chat = chatOf({ agent: 'codex' })
    await act(async () => root.render(<Composer chat={chat} info={null} />))
    await tell({ type: 'agents.state', complete: true, agents: [claude, codex] })
    await wait()

    await type('do not lose this')
    await press('Enter')
    expect(messages()).toEqual([])

    const fallback = infoOf({ agent: 'codex', model: 'gpt-5.6-sol', effort: 'high', mode: 'ask' })
    await tell({
      type: 'chat.history',
      chat: chat.id,
      items: [],
      info: fallback,
      failed: 'ENOENT',
    })
    await act(async () => root.render(<Composer chat={chat} info={fallback} />))
    await wait(20)

    expect(messages()).toEqual([])
    expect(field().textContent).toBe('do not lose this')
    expect(note()).toBe('This message wasn’t sent: this chat couldn’t be loaded.')
  })
})

describe('S015 effort-only or model-only changes never widen default access for new chats', () => {
  it('Route 1: changing effort on a Cursor model (auto fallback) keeps Ask first for new chats', async () => {
    saveChoices({ effort: 'high', mode: 'ask', questions: true, wait: null })
    await act(async () => root.render(<Composer />))
    await tell({ type: 'agents.state', complete: true, agents: [cursor, claude] })
    await wait()

    // Cursor cannot ask, so its displayed mode chip falls back to Auto-approve.
    const modeBtn = shell.querySelector<HTMLElement>('[aria-label^="Permissions:"]')!
    expect(modeBtn.getAttribute('data-mode')).toBe('auto')

    // Change only effort via /effort (which goes through pickEffort -> choose({ effort })).
    await type('/effort medium')
    await press('Enter')

    expect(loadChoices()).toEqual({ effort: 'medium', mode: 'ask', questions: true, wait: null })
  })

  it('Route 2: changing effort or model in a Full-access chat keeps Ask first for new chats', async () => {
    saveChoices({ effort: 'high', mode: 'ask', questions: true, wait: null })
    const chat = chatOf({ agent: 'claude' })
    const fullInfo = infoOf({ agent: 'claude', model: 'opus', effort: 'high', mode: 'full' })
    await act(async () => root.render(<Composer chat={chat} info={fullInfo} />))
    await tell({ type: 'agents.state', complete: true, agents: [claude] })
    await wait()

    // Move effort in the Full-access chat.
    await type('/effort low')
    await press('Enter')
    expect(loadChoices()).toEqual({ effort: 'low', mode: 'ask', questions: true, wait: null })

    // Pick another model in the Full-access chat.
    await type('/model sonnet')
    await press('Enter')
    expect(loadChoices()).toEqual({ effort: 'low', mode: 'ask', questions: true, wait: null })
  })

  it('lists how much an agent may do and no plan mode, also for one that could plan', async () => {
    const chat = chatOf({ agent: 'claude' })
    const old = infoOf({ agent: 'claude', model: 'opus', effort: 'low', mode: 'ask' })
    await act(async () => root.render(<Composer chat={chat} info={old} />))
    await tell({ type: 'agents.state', complete: true, agents: [claude] })
    await wait()
    await act(async () => {
      shell
        .querySelector<HTMLElement>('button[aria-label^="Permissions:"]')!
        .dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }))
    })
    await wait()
    const rows = [...shell.querySelectorAll<HTMLElement>('[role="option"]')]
    expect(rows.length).toBeGreaterThan(1)
    expect(rows.some((row) => /plan/i.test(row.textContent ?? ''))).toBe(false)
  })

  it('changing only mode in an old chat keeps the saved effort for new chats', async () => {
    saveChoices({ effort: 'high', mode: 'ask', questions: true, wait: null })
    const chat = chatOf({ agent: 'claude' })
    const lowInfo = infoOf({ agent: 'claude', model: 'opus', effort: 'low', mode: 'ask' })
    await act(async () => root.render(<Composer chat={chat} info={lowInfo} />))
    await tell({ type: 'agents.state', complete: true, agents: [claude] })
    await wait()

    // Open Permissions menu and pick Auto-approve.
    await act(async () => {
      shell
        .querySelector<HTMLElement>('button[aria-label^="Permissions:"]')!
        .dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }))
    })
    await wait()
    const autoRow = [...shell.querySelectorAll<HTMLElement>('[role="option"]')].find((row) =>
      row.textContent?.includes('Auto'),
    )!
    await act(async () => {
      autoRow.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }))
    })
    await wait()

    expect(loadChoices()).toEqual({ effort: 'high', mode: 'auto', questions: true, wait: null })
  })
})

describe('S029 mid-message slash paths and bare slashes send as written', () => {
  it.each([
    'write a test for /account',
    'why is the page empty at /chat',
    'the 500 comes from /set',
    'move it to /run',
    'add a page at /think',
    'check /setup',
    'check /limits',
    'what is in /',
  ])('sends "%s" on Enter without opening status or rewriting to a command', async (sentence) => {
    const chat = chatOf({ agent: 'claude' })
    const chatInfo = infoOf({ agent: 'claude', model: 'opus' })
    await act(async () => root.render(<Composer chat={chat} info={chatInfo} />))
    await tell({ type: 'agents.state', complete: true, agents: [claude] })
    await wait()

    await type(sentence)
    await press('Enter')

    expect(said()).toEqual([sentence])
    expect(shell.querySelector('form')?.hasAttribute('data-status')).toBe(false)
    expect(field().textContent).toBe('')
  })
})

describe('S030 exact command and alias ranking over longer prefixes', () => {
  it('runs /review instead of /review-pr when typed in full', async () => {
    const chat = chatOf({ agent: 'claude' })
    const chatInfo = infoOf({ agent: 'claude', model: 'opus' })
    await act(async () => root.render(<Composer chat={chat} info={chatInfo} />))
    await tell({ type: 'agents.state', complete: true, agents: [claude] })
    await tell({
      type: 'chat.commands',
      cwd: chat.cwd,
      commands: [
        { name: 'review-pr', description: 'Review a PR', own: true },
        { name: 'review', description: 'Review changes' },
      ],
    })
    await wait()

    await type('/review')
    await press('Enter')
    expect(said()).toEqual(['/review'])
  })

  it('runs a command matching an exact alias instead of a longer custom prefix', async () => {
    const chat = chatOf({ agent: 'claude' })
    const chatInfo = infoOf({ agent: 'claude', model: 'opus' })
    await act(async () => root.render(<Composer chat={chat} info={chatInfo} />))
    await tell({ type: 'agents.state', complete: true, agents: [claude] })
    await tell({
      type: 'chat.commands',
      cwd: chat.cwd,
      commands: [
        { name: 'review-pr', description: 'Review a PR', own: true },
        { name: 'code-review', aliases: ['review'], description: 'Review changes' },
      ],
    })
    await wait()

    await type('/review')
    await press('Enter')
    expect(said()).toEqual(['/code-review'])
  })

  it('runs /clear for its /new alias instead of a custom /new-component command', async () => {
    const ran: string[] = []
    const chat = chatOf({ agent: 'claude' })
    const chatInfo = infoOf({ agent: 'claude', model: 'opus' })
    await act(async () =>
      root.render(
        <Composer chat={chat} info={chatInfo} onCommand={(name) => void ran.push(name)} />,
      ),
    )
    await tell({ type: 'agents.state', complete: true, agents: [claude] })
    await tell({
      type: 'chat.commands',
      cwd: chat.cwd,
      commands: [{ name: 'new-component', description: 'Scaffold component', own: true }],
    })
    await wait()

    await type('/new')
    await press('Enter')
    expect(ran).toEqual(['clear'])
    expect(said()).toEqual([])
  })
})

describe('S064 /parallel with mentions, files, or pictures', () => {
  it('passes relative @ mention paths to runParallel and never sends to the current chat', async () => {
    const chat = chatOf({ agent: 'claude' })
    const chatInfo = infoOf({ agent: 'claude', model: 'opus' })
    await act(async () => root.render(<Composer chat={chat} info={chatInfo} />))
    await tell({ type: 'agents.state', complete: true, agents: [claude] })
    await wait()

    await type('/parallel 3 fix the header in @app')
    // Pick @src/app.ts from MentionMenu.
    await press('Enter')
    expect(chips()).toHaveLength(1)

    // Submit /parallel.
    await press('Enter')
    expect(messages()).toEqual([])
    expect(parallelState.calls).toEqual([
      { rest: '3 fix the header in @src/app.ts', cwd: chat.cwd },
    ])
    expect(field().textContent).toBe('')
  })

  it('preserves the @ mention prompt in the box when runParallel fails to start', async () => {
    parallelState.starts = false
    const chat = chatOf({ agent: 'claude' })
    const chatInfo = infoOf({ agent: 'claude', model: 'opus' })
    await act(async () => root.render(<Composer chat={chat} info={chatInfo} />))
    await tell({ type: 'agents.state', complete: true, agents: [claude] })
    await wait()

    await type('/parallel 3 fix @app')
    await press('Enter')
    await press('Enter')

    expect(messages()).toEqual([])
    expect(field().textContent?.trim()).toBe('/parallel 3 fix @src/app.ts')
    expect(note()).toBe('Those runs could not start.')
  })

  it('keeps the whole draft and warns when /parallel has an attached picture or file', async () => {
    const chat = chatOf({ agent: 'claude' })
    const chatInfo = infoOf({ agent: 'claude', model: 'opus' })
    await act(async () => root.render(<Composer chat={chat} info={chatInfo} />))
    await tell({ type: 'agents.state', complete: true, agents: [claude] })
    await wait()

    await type('/parallel 3 fix the header in ')
    await paste([png('header.png')])
    expect(chips()).toHaveLength(1)

    await press('Enter')
    // Must not start parallel runs or fall through to chat.send in the current folder.
    expect(parallelState.calls).toEqual([])
    expect(messages()).toEqual([])
    expect(chips()).toHaveLength(1)
    expect(field().textContent).toContain('/parallel 3 fix the header in ')
    expect(note()).toBe(PARALLEL_NO_FILES)
  })

  it('keeps the whole draft and warns when /parallel mixes an @ mention with an attached picture', async () => {
    const chat = chatOf({ agent: 'claude' })
    const chatInfo = infoOf({ agent: 'claude', model: 'opus' })
    await act(async () => root.render(<Composer chat={chat} info={chatInfo} />))
    await tell({ type: 'agents.state', complete: true, agents: [claude] })
    await wait()

    await type('/parallel 3 fix @app')
    await press('Enter')
    await paste([png('ref.png')])
    expect(chips()).toHaveLength(2)

    await press('Enter')
    expect(parallelState.calls).toEqual([])
    expect(messages()).toEqual([])
    expect(chips()).toHaveLength(2)
    expect(note()).toBe(PARALLEL_NO_FILES)
  })
})
