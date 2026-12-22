// @vitest-environment happy-dom
import type { Agent, ChatInfo, ChatSummary, ClientMessage } from '@yolren/contracts'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// React's act() outside a test renderer.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const heard = vi.hoisted(() => new Set<(message: unknown) => void>())
const sent = vi.hoisted(() => [] as ClientMessage[])

vi.mock('./host', async (original) => ({
  ...(await original<typeof import('./host')>()),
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
  listAllFiles: async () => ({ files: ['README.md', 'src/app.ts'], truncated: false }),
}))
/** Whether the server has groups of runs, and how a start of one goes. */
const runs = vi.hoisted(() => ({ on: false, starts: true }))
vi.mock('./features/parallel/parallel', async (original) => ({
  ...(await original<typeof import('./features/parallel/parallel')>()),
  useParallelEnabled: () => runs.on,
  runParallel: async (_rest: string, here: { onStarted?: () => void }) => {
    if (!runs.starts) return 'Those runs could not start.'
    here.onStarted?.()
    return '2 runs started.'
  },
}))
vi.mock('./running', () => ({ drawRunning: () => () => {} }))
vi.mock('./Tip', () => ({ Tip: () => null }))

const { Composer } = await import('./Composer')
const { handedBack, takeBack } = await import('./features/answers/drafts')

const agent = {
  id: 'claude',
  name: 'Claude Code',
  logo: 'anthropic',
  installed: true,
  active: 'default',
  chosen: 'default',
  can: { plan: true },
  accounts: [{ id: 'default', builtIn: true, signedIn: true, limits: [], standing: 'ready' }],
  models: [{ id: 'opus', name: 'Opus', default: true, efforts: ['low', 'high'] }],
  modes: ['ask', 'auto', 'full'],
} as Agent
/** Each test has a chat of its own: a box keeps what it holds when it goes. */
let made = 0
const chatOf = (over: Partial<ChatSummary> = {}): ChatSummary => ({
  id: `chat-${made}`,
  title: 'A chat',
  cwd: 'E:/p',
  agent: 'claude',
  created: 1,
  updated: 1,
  state: 'idle',
  unread: false,
  ...over,
})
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
let shell: HTMLElement
let field: HTMLElement
const realExec = document.execCommand
const realModify = Selection.prototype.modify

const wait = (ms = 0) => act(async () => await new Promise((resolve) => setTimeout(resolve, ms)))
const tell = (message: unknown) =>
  act(async () => {
    for (const listener of heard) listener(message)
  })

beforeEach(() => {
  made += 1
  sent.length = 0
  runs.on = false
  runs.starts = true
  localStorage.clear()
  // New chat's box keeps nothing from the test before.
  takeBack(null)
  // happy-dom draws nothing: a box counts as in view unless its page is put aside.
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
  // happy-dom has no editing commands: they act on the selection, as the browser's do.
  document.execCommand = ((command: string, _ui: boolean, text?: string) => {
    const range = getSelection()!.getRangeAt(0)
    range.deleteContents()
    if (command === 'insertText' && text) {
      const node = document.createTextNode(text)
      range.insertNode(node)
      range.setStartAfter(node)
      range.collapse(true)
    }
    field.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: command }))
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
  delete (HTMLElement.prototype as Partial<HTMLElement>).checkVisibility
  Selection.prototype.modify = realModify
})

type Props = Parameters<typeof Composer>[0]
async function draw(over: Partial<ChatSummary> | null = {}, props: Partial<Props> = {}) {
  await act(async () =>
    root.render(<Composer chat={over && chatOf(over)} info={over && info} {...props} />),
  )
  await tell({ type: 'agents.state', complete: true, agents: [agent] })
  await wait()
  field = shell.querySelector<HTMLElement>('.yl-chat__field')!
  field.focus()
}
/** The caret in the box's first text, as a click or an arrow leaves it. */
const caret = (at: number) =>
  act(async () => {
    const range = document.createRange()
    range.setStart(field.firstChild!, at)
    range.collapse(true)
    getSelection()!.removeAllRanges()
    getSelection()!.addRange(range)
    document.dispatchEvent(new Event('selectionchange'))
  })
async function type(words: string) {
  field.textContent = words
  if (words) await caret(words.length)
  await act(async () => field.dispatchEvent(new InputEvent('input', { bubbles: true })))
  await wait()
}
async function press(key: string, more: KeyboardEventInit = {}) {
  await act(async () =>
    field.dispatchEvent(
      new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...more }),
    ),
  )
  await wait()
}
const note = () => shell.querySelector('.yl-chat__note')?.textContent ?? ''
const chips = () => [...field.querySelectorAll<HTMLElement>('.yl-inline')]
/** A paste with what a program put on the clipboard: its words, its files, or both. */
async function paste(files: File[], words = '') {
  const event = new Event('paste', { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'clipboardData', {
    value: {
      files,
      types: [...(words ? ['text/plain'] : []), ...(files.length ? ['Files'] : [])],
      getData: (type: string) => (type === 'text/plain' ? words : ''),
    },
  })
  await act(async () => field.dispatchEvent(event))
  return event
}
const png = (name = 'image.png') => new File([new Uint8Array(4)], name, { type: 'image/png' })
const messages = () => sent.filter((one) => one.type === 'chat.send')
/** The words of each message sent, in the order they went. */
const said = () =>
  messages().map((one) => one.parts.map((part) => ('text' in part ? part.text : '[]')).join(''))

describe('a command picked from the menu', () => {
  it('runs with Enter, though only its first letters were typed', async () => {
    const ran: string[] = []
    await draw({}, { onCommand: (name) => void ran.push(name) })
    await type('/cle')
    await press('Enter')
    expect(ran).toEqual(['clear'])
    expect(said()).toEqual([])
    expect(field.textContent).toBe('')
  })

  it('runs when it was reached with the arrows, or clicked', async () => {
    const ran: string[] = []
    await draw({}, { onCommand: (name) => void ran.push(name) })
    await type('/')
    await press('ArrowDown')
    await press('Enter')
    expect(ran).toEqual(['fork'])
    await type('/cle')
    const row = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((one) =>
      one.textContent?.includes('clear'),
    )!
    await act(async () => row.click())
    expect(ran).toEqual(['fork', 'clear'])
    expect(said()).toEqual([])
  })

  it('of the agent’s goes to the agent by its whole name', async () => {
    await draw()
    await tell({
      type: 'chat.commands',
      cwd: 'E:/p',
      commands: [{ name: 'review', description: 'Reviews the changes' }],
    })
    await type('/revi')
    await press('Enter')
    expect(said()).toEqual(['/review'])
  })
})
