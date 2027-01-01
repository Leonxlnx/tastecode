// @vitest-environment happy-dom
import {
  CREATIFY_PATH,
  type Agent,
  type ChatInfo,
  type ChatSummary,
  type ClientMessage,
} from '@yolren/contracts'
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
  listAllFiles: async (path: string) => {
    if (path === 'E:/slow') await slow.read
    return { files: ['README.md', 'src/app.ts'], truncated: false }
  },
}))
/** The folder whose files take a while to list. */
const slow = vi.hoisted(() => ({ read: Promise.resolve() }))
const feedback = vi.hoisted(() => ({ enabled: false, open: vi.fn(() => true) }))
vi.mock('./features/feedback/feedback', async (original) => ({
  ...(await original<typeof import('./features/feedback/feedback')>()),
  useCanSendFeedback: () => feedback.enabled,
  openFeedback: feedback.open,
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
/** What is kept on the disk beside the window's storage: happy-dom has none. */
const onShelf = vi.hoisted(() => new Map<string, unknown>())
/** The disk takes its time over it until this is called. */
const disk = vi.hoisted(() => ({ ready: undefined as Promise<void> | undefined }))
vi.mock('./features/drafts/shelf', () => ({
  shelf: () => ({
    get: async (key: string) => {
      await disk.ready
      return onShelf.get(key)
    },
    put: async (key: string, value: unknown) => !!onShelf.set(key, value),
    drop: async (key: string) => void onShelf.delete(key),
    keys: async () => [...onShelf.keys()],
  }),
}))
vi.mock('./running', () => ({ drawRunning: () => () => {} }))
vi.mock('./Tip', () => ({ Tip: () => null }))

const { Composer } = await import('./Composer')
const { handedBack, takeBack } = await import('./features/answers/drafts')
const { boxes, keptDraft } = await import('./features/drafts/kept')
const { deleteChat } = await import('./chat/store')
const { FILES_WAIT_MS } = await import('./features/composer/held')
const { carryOn, startFresh } = await import('./features/carry/carry')
const { SLOW_FILES_MS } = await import('./features/composer/slowFiles')
const { setFixed } = await import('./features/defaults/fixed')
const { rememberChatModel } = await import('./models')
const { learn, usedLately } = await import('./features/composer/picks')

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
  feedback.enabled = false
  feedback.open.mockClear()
  runs.on = false
  runs.starts = true
  localStorage.clear()
  onShelf.clear()
  disk.ready = undefined
  // New chat's box keeps nothing from the test before.
  takeBack(null)
  boxes.clear()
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
    if (command === 'insertHTML' && text) range.insertNode(range.createContextualFragment(text))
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
/** One that was deleted since it was attached. */
const gonePng = (name: string) => {
  const photo = png(name)
  photo.arrayBuffer = () => Promise.reject(new Error('NotReadableError'))
  return photo
}
const notes = () =>
  [...shell.querySelectorAll('.yl-chat__note')].map((one) => one.textContent ?? '')
const messages = () => sent.filter((one) => one.type === 'chat.send')
/** The words of each message sent, in the order they went. */
const said = () =>
  messages().map((one) => one.parts.map((part) => ('text' in part ? part.text : '[]')).join(''))

// First in the file: once the agents have been told, this window knows them for good.
describe('before the agents are known', () => {
  it('names no model and asks for none, then shows the one a new chat starts on', async () => {
    const name = () => shell.querySelector('.yl-chat__part--model .nd-swap__word')?.textContent
    await act(async () => root.render(<Composer chat={null} info={null} />))
    expect(name()).toBe('')
    await tell({ type: 'agents.state', complete: true, agents: [agent] })
    expect(shell.querySelector('.yl-chat__part--model')?.textContent).toContain('Opus')
    expect(shell.textContent).not.toContain('Choose model')
  })
})

describe('a command picked from the menu', () => {
  it('hides /feedback without an inbox and keeps a typed draft out of chat', async () => {
    await draw()
    await tell({
      type: 'chat.commands',
      cwd: 'E:/p',
      commands: [{ name: 'feedback', description: 'Send feedback' }],
    })
    await type('/feedback')
    expect(document.querySelector('.yl-slash:not([data-closing])')).toBeNull()
    await type('/feedback The menu disappeared')
    await press('Enter')
    expect(field.textContent).toBe('/feedback The menu disappeared')
    expect(feedback.open).not.toHaveBeenCalled()
    expect(said()).toEqual([])
  })

  it('offers /feedback with an inbox and opens the sheet with the typed draft', async () => {
    feedback.enabled = true
    await draw()
    await type('/feed')
    expect(document.querySelector('.yl-slash')?.textContent).toContain('feedback')
    await type('/feedback The menu disappeared')
    await press('Enter')
    expect(feedback.open).toHaveBeenCalledWith('slash_command', {
      message: 'The menu disappeared',
      chat: chatOf().id,
    })
    expect(said()).toEqual([])
    expect(field.textContent).toBe('')
  })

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

describe('a command with words after it', () => {
  it('/new and /clear take the words to New chat’s box, after what waits there', async () => {
    localStorage.setItem('yolren.drafts', JSON.stringify({ '': { text: 'half a thought', at: 1 } }))
    await draw({}, { onCommand: () => null })
    await type('/new fix the login bug')
    await press('Enter')
    expect(field.textContent).toBe('')
    // The tab turns to New chat, whose box is another one.
    await act(async () => root.render(null))
    await draw(null)
    expect(field.textContent).toBe('half a thought\n\nfix the login bug')
    expect(said()).toEqual([])
  })

  const leftOut = '“shot.png” can’t be read any more. Add it again.'

  it.each([
    ['words', '/clear compare this', 'compare this'],
    ['nothing else', '/clear ', ''],
  ])('/clear names a file that can’t come along with %s', async (_with, typed, there) => {
    await draw({}, { onCommand: () => null })
    await type(typed)
    await paste([gonePng('shot.png')])
    await press('Enter')
    await act(async () => root.render(null))
    await draw(null)
    expect(field.textContent?.trim()).toBe(there)
    expect(chips()).toHaveLength(0)
    expect(notes()).toContain(leftOut)
    await press('Enter')
    expect(notes()).not.toContain(leftOut)
  })

  it('/clear leaves them in the box where the chat is new already', async () => {
    await draw(null)
    await type('/clear fix the login bug')
    await press('Enter')
    expect(field.textContent).toBe('fix the login bug')
  })

  it('/fork takes them to the fork’s box', async () => {
    await draw({}, { onCommand: () => 'chat-fork' })
    await type('/fork try it with a worker')
    await press('Enter')
    expect(field.textContent).toBe('')
    expect(takeBack('chat-fork')?.parts).toEqual([{ text: 'try it with a worker' }])
  })

  it('/fork keeps everything in the box, and says so, where the chat can’t be forked', async () => {
    await draw({}, { onCommand: () => undefined })
    await type('/fork try it with a worker')
    await press('Enter')
    expect(field.textContent).toBe('/fork try it with a worker')
    expect(note()).toBe('This chat can’t be forked yet.')
    await type('try it with a worker')
    expect(note()).toBe('')
  })

  it('/status leaves them in the box', async () => {
    await draw()
    await type('/status why is it slow')
    await press('Enter')
    expect(field.textContent).toBe('why is it slow')
    expect(shell.querySelector('form')?.hasAttribute('data-status')).toBe(true)
    expect(said()).toEqual([])
  })

  it('/parallel gives its prompt back when the runs can’t start', async () => {
    runs.on = true
    runs.starts = false
    await draw()
    await type('/parallel 2 fix the header')
    await press('Enter')
    expect(field.textContent).toBe('/parallel 2 fix the header')
    expect(note()).toBe('Those runs could not start.')
    runs.starts = true
    await press('Enter')
    expect(field.textContent).toBe('')
  })
})

describe('a command’s name in a sentence', () => {
  it.each([
    'please add a /rename command to the CLI',
    'fix the crash in the /model picker',
    'write a test for /effort high',
  ])('goes to the agent as written: %s', async (words) => {
    await draw()
    await type(words)
    await press('Enter')
    expect(said()).toEqual([words])
    expect(sent.some((one) => one.type === 'chat.rename' || one.type === 'chat.setup')).toBe(false)
  })

  it('keeps a name written out in full: the command runs, the word stays', async () => {
    await draw()
    await type('add a health route at /status')
    await press('Enter')
    expect(field.textContent).toBe('add a health route at /status')
    expect(said()).toEqual([])
    await press('Enter')
    expect(said()).toEqual(['add a health route at /status'])
  })

  it('runs one that was put in from the menu, and leaves the rest', async () => {
    await draw()
    await type('tidy up /ren')
    await press('Enter')
    expect(field.textContent).toBe('tidy up /rename ')
    await type('tidy up /rename Sidebar')
    await press('Enter')
    expect(sent.find((one) => one.type === 'chat.rename')).toMatchObject({ title: 'Sidebar' })
    expect(field.textContent).toBe('tidy up ')
    expect(said()).toEqual([])
  })

  it('is a word again in the next message, once the one it was put into has gone', async () => {
    await draw()
    await type('tidy up /ren')
    await press('Enter')
    await press('Enter')
    expect(said()).toEqual(['tidy up /rename '])
    // In one go, as a paste puts it in.
    await type('please add a /rename command to the CLI')
    await press('Enter')
    expect(said()).toEqual(['tidy up /rename ', 'please add a /rename command to the CLI'])
    expect(sent.some((one) => one.type === 'chat.rename')).toBe(false)
  })
})

describe('a model or a level that isn’t there', () => {
  it('stays in the box, and the note says so', async () => {
    await draw()
    await type('/model opsu')
    await press('Enter')
    expect(field.textContent).toBe('/model opsu')
    expect(note()).toBe('Claude Code has no model called “opsu”. Type /model to see them all.')
    await type('/effort max')
    expect(note()).toBe('')
    await press('Enter')
    expect(field.textContent).toBe('/effort max')
    expect(note()).toBe('Opus has no “max” level. Its levels: Low, High.')
    expect(said()).toEqual([])
  })

  const picked = async (after: string) => {
    await draw()
    await type('write a test for /eff')
    await press('Enter')
    expect(field.textContent).toBe('write a test for /effort ')
    await type(`write a test for /effort ${after}`)
    await press('Enter')
  }

  it('is said once for one picked in a sentence, which then goes as it is written', async () => {
    await picked('handling')
    expect(note()).toBe('Opus has no “handling” level. Its levels: Low, High.')
    expect(said()).toEqual([])
    await press('Enter')
    expect(said()).toEqual(['write a test for /effort handling'])
    expect(field.textContent).toBe('')
    expect(note()).toBe('')
  })

  it('runs from the sentence once it is put right', async () => {
    await picked('lwo')
    await type('write a test for /effort low')
    expect(note()).toBe('')
    await press('Enter')
    expect(sent.find((one) => one.type === 'chat.setup')).toMatchObject({
      setup: { effort: 'low' },
    })
    expect(field.textContent).toBe('write a test for ')
    expect(said()).toEqual([])
  })
})

describe('the menus and the caret', () => {
  it('say that the files are being read while the first list of a folder takes a while', async () => {
    let listed = () => {}
    slow.read = new Promise<void>((resolve) => (listed = resolve))
    const menu = () => document.querySelector('.yl-mention:not([data-closing])')
    await draw({ cwd: 'E:/slow' })
    await type('fix @app')
    expect(menu()).toBeNull()
    await wait(SLOW_FILES_MS + 50)
    expect(menu()?.textContent).toContain('Reading the files…')
    listed()
    await wait()
    expect(menu()?.textContent).toContain('app.ts')
    expect(menu()?.textContent).not.toContain('Reading')
  })

  it('let go of the @ when the caret goes back into the sentence', async () => {
    await draw()
    await type('fix the bug in @app')
    expect(document.querySelector('.yl-mention:not([data-closing])')).toBeTruthy()
    await caret(7)
    await wait()
    expect(document.querySelector('.yl-mention:not([data-closing])')).toBeNull()
    await press('Enter')
    expect(said()).toEqual(['fix the bug in @app'])
  })

  it('let go of a slash command in a sentence the same way', async () => {
    await draw()
    await type('tidy up /sta')
    await caret(3)
    await wait()
    await press('Enter')
    expect(said()).toEqual(['tidy up /sta'])
  })

  const slashMenu = () => document.querySelector('.yl-slash:not([data-closing])')
  const slashRow = async () => {
    await act(async () => shell.querySelector<HTMLElement>('[aria-label="Attach"]')!.click())
    const row = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((one) =>
      one.textContent?.includes('Slash commands'),
    )!
    await act(async () => row.click())
    await wait(20)
  }

  it('open from the + menu after a word', async () => {
    await draw()
    await type('fix the header')
    await slashRow()
    expect(field.textContent).toBe('fix the header /')
    expect(slashMenu()).toBeTruthy()
  })

  it('open again for a slash after an earlier one was closed with Escape', async () => {
    await draw()
    await type('/')
    await press('Escape')
    expect(slashMenu()).toBeNull()
    await type('')
    await type('/')
    expect(slashMenu()).toBeTruthy()
  })
})

describe('a paste', () => {
  it('of words that come with a picture of themselves is the words', async () => {
    await draw()
    const event = await paste([png()], 'Name\tTotal')
    // Left to the browser, which puts the words in.
    expect(event.defaultPrevented).toBe(false)
    expect(chips()).toHaveLength(0)
  })

  it('of a picture alone attaches it', async () => {
    await draw()
    const event = await paste([png()])
    expect(event.defaultPrevented).toBe(true)
    expect(chips()).toHaveLength(1)
  })

  it('of a file attaches it, though its name comes with it as words', async () => {
    await draw()
    await paste([new File(['x'], 'notes.txt', { type: 'text/plain' })], 'notes.txt')
    expect(chips()).toHaveLength(1)
  })
})

describe('a picture in a message that isn’t sent', () => {
  // Walk through 0.6.9, W069-8: the words came back, the picture beside them did not.
  it('is in the box again after a restart, and goes with the message', async () => {
    await draw()
    await type('make it like this')
    await paste([png('sketch.png')])
    await act(async () => root.unmount())
    // What the window held goes with it.
    boxes.clear()
    root = createRoot(shell)
    await draw()
    expect(chips().map((chip) => chip.title)).toEqual(['sketch.png · 4 B'])
    await press('Enter')
    await wait(20)
    expect(messages().at(-1)!.parts).toMatchObject([
      { text: 'make it like this ' },
      { image: { name: 'sketch.png' } },
      { text: ' ' },
    ])
    expect(onShelf.size).toBe(0)
  })

  describe('sent before the disk has given it back', () => {
    /** The app started again, with `words` and a picture after them in the box. */
    async function restart(words: string) {
      await draw()
      await type(words)
      await paste([png('sketch.png')])
      await act(async () => root.unmount())
      boxes.clear()
      root = createRoot(shell)
      let give = () => {}
      disk.ready = new Promise((ready) => (give = ready))
      await draw()
      expect(chips()).toHaveLength(0)
      return async () => {
        give()
        await wait(20)
      }
    }
    const sketch = { image: { name: 'sketch.png' } }

    it.each([
      ['beside the words', 'make it like this'],
      ['on a line of its own', 'make it like this\n'],
    ])('goes with it, %s', async (_where, words) => {
      const give = await restart(words)
      await press('Enter')
      await press('Enter')
      expect(messages()).toEqual([])
      expect(field.textContent).toContain('make it like this')
      await give()
      expect(messages()).toHaveLength(1)
      expect(messages()[0]!.parts).toMatchObject([{}, sketch, {}])
      expect(chips()).toHaveLength(0)
      expect(field.textContent).toBe('')
    })

    it('stays when its words are changed first, until it is sent again', async () => {
      const give = await restart('make it like this')
      await press('Enter')
      field.append(' but blue')
      await act(async () => field.dispatchEvent(new InputEvent('input', { bubbles: true })))
      await give()
      expect(messages()).toEqual([])
      expect(chips()).toHaveLength(1)
      await press('Enter')
      await wait(20)
      expect(messages()[0]!.parts).toMatchObject([
        { text: 'make it like this ' },
        sketch,
        { text: '  but blue' },
      ])
    })

    it('says so when it takes too long, and then goes without it', async () => {
      const give = await restart('make it like this')
      const enter = () =>
        act(async () =>
          field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })),
        )
      vi.useFakeTimers()
      try {
        await enter()
        await act(() => vi.advanceTimersByTimeAsync(FILES_WAIT_MS - 1))
        expect(note()).toBe('')
        await act(() => vi.advanceTimersByTimeAsync(1))
        expect(note()).toContain('still loading')
      } finally {
        vi.useRealTimers()
      }
      await press('Enter')
      expect(said().map((words) => words.trim())).toEqual(['make it like this'])
      expect(note()).toBe('')
      // It is in the box when it comes, not gone. Its place was in the words that went: a browser
      // moves that into the box with them, happy-dom leaves it where it was.
      const insert = Range.prototype.insertNode
      const moved = vi.spyOn(Range.prototype, 'insertNode').mockImplementation(function (
        this: Range,
        node: Node,
      ) {
        if (!field.contains(this.startContainer)) this.setStart(field, 0)
        insert.call(this, node)
      })
      await give()
      moved.mockRestore()
      expect(chips()).toHaveLength(1)
      expect(messages()).toHaveLength(1)
    })

    /** Another chat is opened in its tab. */
    const leave = () => act(async () => root.render(null))

    it.each([
      ['after', false],
      ['before', true],
    ])('goes once its box is drawn again, %s it has come', async (_when, first) => {
      const give = await restart('make it like this')
      await press('Enter')
      await leave()
      if (first) await give()
      expect(messages()).toEqual([])
      await draw()
      if (!first) {
        expect(messages()).toEqual([])
        await give()
      }
      await wait(20)
      expect(messages()).toHaveLength(1)
      expect(messages()[0]!.parts).toMatchObject([{}, sketch, {}])
      expect(field.textContent).toBe('')
      // Once: what is written there next waits for its own Enter.
      await type('and blue')
      await leave()
      await draw()
      await wait(20)
      expect(field.textContent).toBe('and blue')
      expect(messages()).toHaveLength(1)
    })

    it('stays when its words were changed before its box went', async () => {
      const give = await restart('make it like this')
      await press('Enter')
      field.append(' but blue')
      await act(async () => field.dispatchEvent(new InputEvent('input', { bubbles: true })))
      await leave()
      await draw()
      await give()
      expect(messages()).toEqual([])
      expect(chips()).toHaveLength(1)
    })

    it('stays when its chat was to be deleted meanwhile, and was not', async () => {
      const give = await restart('make it like this')
      const chat = `chat-${made}`
      await press('Enter')
      deleteChat(chat)
      await leave()
      await tell({ type: 'chat.deleted', chat, gone: false })
      await draw()
      await give()
      expect(messages()).toEqual([])
      expect(chips()).toHaveLength(1)
    })
  })

  describe('in a chat that is deleted', () => {
    /** Written, and the chat deleted: its box goes after it. */
    async function written() {
      await draw()
      await type('make it like this')
      await paste([png('sketch.png')])
      const chat = `chat-${made}`
      expect([keptDraft(chat), onShelf.size]).toEqual(['make it like this  ', 1])
      deleteChat(chat)
      await act(async () => root.render(null))
      return chat
    }

    it('goes with it', async () => {
      const chat = await written()
      await tell({ type: 'chat.deleted', chat, gone: true })
      expect(keptDraft(chat)).toBe('')
      expect(boxes.has(chat)).toBe(false)
      expect(onShelf.size).toBe(0)
    })

    it('goes with it also when the box is still up as the server says so', async () => {
      await draw()
      await type('make it like this')
      await paste([png('sketch.png')])
      const chat = `chat-${made}`
      deleteChat(chat)
      await tell({ type: 'chat.deleted', chat, gone: true })
      await act(async () => root.render(null))
      expect(keptDraft(chat)).toBe('')
      expect(boxes.has(chat)).toBe(false)
      expect(onShelf.size).toBe(0)
    })

    it.each([
      ['at once', false],
      ['after a restart', true],
    ])('is there again when the server keeps the chat, %s', async (_when, restarted) => {
      const chat = await written()
      await tell({ type: 'chat.deleted', chat, gone: false })
      if (restarted) boxes.clear()
      await draw()
      await wait(20)
      expect(field.textContent).toContain('make it like this')
      expect(chips().map((chip) => chip.title)).toEqual(['sketch.png · 4 B'])
      expect(messages()).toEqual([])
    })
  })
})

describe('a file dropped on a chip', () => {
  it.each([
    ['its first half', -1, ['b.txt', 'a.txt']],
    ['its second half', 1, ['a.txt', 'b.txt']],
  ])('goes beside it, on %s', async (_where, clientX, order) => {
    await draw()
    await paste([new File(['a'], 'a.txt', { type: 'text/plain' })])
    const over = document.createRange()
    over.setStart(field.querySelector('.yl-inline__name')!.firstChild!, 1)
    document.caretRangeFromPoint = () => over.cloneRange()
    const drop = new Event('drop', { bubbles: true, cancelable: true })
    Object.assign(drop, {
      clientX,
      clientY: 0,
      dataTransfer: { types: ['Files'], files: [new File(['b'], 'b.txt')] },
    })
    await act(async () => field.dispatchEvent(drop))
    expect(chips().map((chip) => chip.textContent)).toEqual(order)
    expect(field.querySelector('.yl-inline .yl-inline')).toBeNull()
    await press('Enter')
    expect(messages()[0]?.parts.filter((part) => 'file' in part)).toHaveLength(2)
  })
})

describe('what is dropped beside the box', () => {
  const bridge = window as unknown as { yolren?: unknown }
  const script = new File(['a'], 'three.js', { type: 'text/javascript' })
  const fire = (type: string, isDirectory: boolean | null) => {
    const event = new Event(type, { bubbles: true, cancelable: true })
    const entry = isDirectory === null ? null : { isDirectory }
    Object.assign(event, {
      dataTransfer: {
        types: ['Files'],
        items: [{ kind: 'file', type: script.type, webkitGetAsEntry: () => entry }],
        files: [script],
      },
    })
    return act(async () => void shell.querySelector('.yl-page')!.dispatchEvent(event))
  }
  const lit = () => shell.querySelector('.yl-chat')!.hasAttribute('data-drop')

  it.each([
    ['is attached when it is a file', false, ['three.js']],
    ['is left to the window when it is a folder, even one named like a file', true, []],
  ])('%s', async (_name, folder, attached) => {
    await act(async () =>
      root.render(
        <div className="yl-page">
          <Composer chat={chatOf({})} info={info} />
        </div>,
      ),
    )
    field = shell.querySelector<HTMLElement>('.yl-chat__field')!
    bridge.yolren = { dropped: async () => [], pathForFile: () => '' }
    try {
      // What it is, is only known once it is dropped.
      await fire('dragover', null)
      expect(lit()).toBe(true)
      await fire('drop', folder)
    } finally {
      delete bridge.yolren
    }
    expect(lit()).toBe(false)
    expect(chips().map((chip) => chip.textContent)).toEqual(attached)
  })
})

describe('a message handed back to a box out of sight', () => {
  it('leaves the caret where you type', async () => {
    await act(async () =>
      root.render(
        <>
          <div className="aside" inert>
            <Composer chat={chatOf({ id: 'chat-a' })} info={info} />
          </div>
          <div className="up">
            <Composer chat={chatOf({ id: 'chat-b' })} info={info} />
          </div>
        </>,
      ),
    )
    await tell({ type: 'agents.state', complete: true, agents: [agent] })
    field = shell.querySelector<HTMLElement>('.up .yl-chat__field')!
    field.focus()
    await type('typing here')
    await act(async () =>
      handedBack({
        type: 'chat.draft',
        chat: 'chat-a',
        parts: [{ text: 'look ' }, { image: { name: 'a.png', mime: 'image/png', data: 'AAAA' } }],
        why: 'No.',
      }),
    )
    const aside = shell.querySelector('.aside .yl-chat__field')!
    expect(aside.textContent).toContain('look ')
    expect(aside.querySelectorAll('.yl-inline')).toHaveLength(1)
    expect(field.contains(getSelection()!.anchorNode)).toBe(true)
  })
})

describe('messages sent one right after another', () => {
  it('reach the chat in that order, also when the first has a picture to read', async () => {
    await draw()
    const photo = png()
    let read = (_bytes: ArrayBuffer) => {}
    photo.arrayBuffer = () => new Promise((resolve) => (read = resolve))
    await paste([photo])
    await press('Enter')
    await type('and make it blue')
    await press('Enter')
    expect(messages()).toHaveLength(0)
    read(new ArrayBuffer(4))
    await wait(20)
    expect(messages().map((one) => Object.keys(one.parts[0]!)[0])).toEqual(['image', 'text'])
  })
})

describe('a message handed back', () => {
  const look = [
    { text: 'make it like this ' },
    { image: { name: 'a.png', mime: 'image/png', data: 'AAAA' } },
  ]
  const back = (chat: string, over: object = {}) =>
    act(async () => handedBack({ type: 'chat.draft', chat, parts: look, why: 'Lost.', ...over }))

  it('is in a box drawn later once, its words and its picture', async () => {
    await back(`chat-${made}`)
    await draw()
    await wait()
    expect(field.textContent).toBe('make it like this ')
    expect(chips()).toHaveLength(1)
  })

  it('has no file for Creatify, whose marker is none', async () => {
    await draw()
    await back(`chat-${made}`, {
      parts: [{ text: 'make a poster' }, { file: { name: 'Creatify', path: CREATIFY_PATH } }],
    })
    expect(field.textContent).toBe('make a poster')
    expect(chips()).toHaveLength(0)
  })

  it('goes after what was typed there, also after a restart', async () => {
    await draw()
    await type('typed')
    await act(async () => root.render(null))
    await back(`chat-${made}`)
    // What a restarted window finds.
    expect(keptDraft(`chat-${made}`)).toBe('typed\n\nmake it like this ')
    await draw()
    await wait()
    expect(field.textContent).toBe('typed\n\nmake it like this ')
    expect(chips()).toHaveLength(1)
  })

  it('goes out of the box again when it was taken after all', async () => {
    const chat = `chat-${made}`
    await draw()
    await type('typed')
    await back(chat, { item: 'late-1' })
    expect(chips()).toHaveLength(1)
    await tell({ type: 'chat.draftSent', chat, item: 'late-1' })
    await wait()
    expect(field.textContent).toBe('typed')
    expect(chips()).toHaveLength(0)
    expect(keptDraft(chat)).toBe('typed')
  })

  it('goes too when the tab shows another chat meanwhile', async () => {
    const chat = `chat-${made}`
    await draw()
    await back(chat, { item: 'late-2' })
    await act(async () => root.render(null))
    await tell({ type: 'chat.draftSent', chat, item: 'late-2' })
    await draw()
    await wait()
    expect(field.textContent).toBe('')
    expect(chips()).toHaveLength(0)
  })

  it('stays when you changed it there', async () => {
    const chat = `chat-${made}`
    await draw()
    await back(chat, { item: 'late-3', parts: [{ text: 'fix it' }] })
    await type('fix it, and the footer')
    await tell({ type: 'chat.draftSent', chat, item: 'late-3' })
    expect(field.textContent).toBe('fix it, and the footer')
  })
})

describe('a file that can’t be read any more', () => {
  it('keeps the message from going, and its words come back', async () => {
    await draw()
    await type('make it like this')
    await paste([gonePng('shot.png')])
    await press('Enter')
    expect(said()).toEqual([])
    expect(field.textContent).toContain('make it like this')
    expect(note()).toBe(
      'This message wasn’t sent: “shot.png” can’t be read any more. Add it again.',
    )
    // Sent without the picture: the note was about the message before.
    await press('Enter')
    expect(said().map((words) => words.trim())).toEqual(['make it like this'])
    expect(field.textContent).toBe('')
    expect(note()).toBe('')
  })

  it('leaves the box empty when it was all there was', async () => {
    await draw()
    await paste([gonePng('shot.png')])
    await press('Enter')
    expect(field.childNodes).toHaveLength(0)
    expect(note()).toBe(
      'This message wasn’t sent: “shot.png” can’t be read any more. Add it again.',
    )
  })

  it.each([
    ['left', false],
    ['left and opened again', true],
  ])('gives the words back, and says why, in a chat you %s meanwhile', async (_how, again) => {
    await draw()
    await type('make it like this')
    const photo = png('shot.png')
    let fail = (_why: Error) => {}
    photo.arrayBuffer = () => new Promise((_resolve, reject) => (fail = reject))
    await paste([photo])
    await press('Enter')
    await act(async () => root.render(null))
    if (again) await draw()
    fail(new Error('NotReadableError'))
    await wait()
    if (!again) await draw()
    await wait()
    expect(field.textContent?.trim()).toBe('make it like this')
    expect(chips()).toHaveLength(0)
    expect(notes()).toContain(
      'This message wasn’t sent: “shot.png” can’t be read any more. Add it again.',
    )
    expect(said()).toEqual([])
  })
})

describe('a menu of the box, once something was chosen in it', () => {
  const button = (label: string) =>
    shell.querySelector<HTMLElement>(`button[aria-label^="${label}"]`)!
  const rows = () => [...shell.querySelectorAll<HTMLElement>('[role="option"]')]
  /** As the mouse does it: the button and then the menu have the focus. */
  const open = async (label: string) => {
    await act(async () => {
      button(label).focus()
      button(label).dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }))
    })
    await wait()
    expect(rows().length).toBeGreaterThan(0)
    expect(document.activeElement).not.toBe(field)
  }

  it.each(['Project:', 'Permissions:'])('%s leaves the typing to the box', async (label) => {
    await draw(null)
    await type('water the herbs')
    await open(label)
    await act(async () =>
      rows()[0]!.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 })),
    )
    expect(document.activeElement).toBe(field)
    // At the end of what was typed, not in front of it.
    const at = getSelection()!.getRangeAt(0)
    expect(field.contains(at.startContainer)).toBe(true)
    at.setStart(field, 0)
    expect(at.toString()).toBe('water the herbs')
  })

  it('gives the focus back to its button when the keys closed it', async () => {
    await draw(null)
    await open('Project:')
    await act(async () =>
      document.activeElement!.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
      ),
    )
    expect(document.activeElement).toBe(button('Project:'))
  })

  it('leaves the focus alone on a click elsewhere', async () => {
    const other = document.createElement('button')
    document.body.append(other)
    await draw(null)
    await open('Project:')
    await act(async () => {
      other.dispatchEvent(new Event('pointerdown', { bubbles: true }))
      other.focus()
    })
    await wait(20)
    expect(document.activeElement).toBe(other)
    other.remove()
  })
})

describe('Send now, while the agent works', () => {
  it('stops what was sent before, never the message itself', async () => {
    localStorage.setItem('yolren.chat.whileWorking', 'now')
    await draw({ state: 'running' })
    await type('use the other file')
    await press('Enter')
    expect(
      sent.map((one) => one.type).filter((one) => one === 'chat.send' || one === 'chat.stop'),
    ).toEqual(['chat.stop', 'chat.send'])
    // A new chat whose agent still starts goes on with it.
    expect(sent.find((one) => one.type === 'chat.stop')).toMatchObject({ keep: true })
  })
})

describe('the account of an open chat', () => {
  const two = {
    ...agent,
    accounts: [
      { ...agent.accounts[0]!, email: 'me@example.com' },
      { ...agent.accounts[0]!, id: 'work', builtIn: false, label: 'Work', email: 'w@example.com' },
    ],
  } as Agent
  const show = async (state: ChatSummary['state'], over: Partial<ChatInfo>) => {
    await draw({ state }, { info: { ...info, account: 'default', ...over } })
    await tell({ type: 'agents.state', complete: true, agents: [two] })
    await wait()
  }
  const chip = () => shell.querySelector<HTMLButtonElement>('.yl-chat__chip--account')!
  const rows = () => [...document.querySelectorAll<HTMLElement>('[role="option"]')]
  const action = () =>
    [...document.querySelectorAll<HTMLElement>('.yl-dd__item')].find((one) =>
      one.textContent?.includes('Stop this turn and switch now'),
    )
  const setups = () => sent.filter((one) => one.type === 'chat.setup')
  const choose = async (on: HTMLElement) => {
    await act(async () => on.click())
    await wait()
  }

  it('picks another one from the box, also while the chat works', async () => {
    await show('running', {})
    expect(chip().title).toBe('me')
    await choose(chip())
    expect(action()).toBeUndefined()
    await choose(rows().find((row) => row.textContent?.includes('Work'))!)
    expect(setups()).toEqual([
      { type: 'chat.setup', chat: expect.any(String), setup: { account: 'work' } },
    ])
  })

  it('says that a picked one waits for the turn, and offers to stop it and switch now', async () => {
    await show('running', { nextAccount: 'work' })
    expect(chip().title).toBe('Work · after this turn')
    expect(chip().getAttribute('aria-label')).toBe('Account: Work · after this turn')
    await choose(chip())
    await choose(action()!)
    expect(setups()).toEqual([
      {
        type: 'chat.setup',
        chat: expect.any(String),
        setup: { account: 'work', accountWhen: 'now' },
      },
    ])
  })

  it('shows what each has left, and says over them when a pick takes over', async () => {
    const full = { id: 'five_hour', label: '5 hours', percent: 100, kind: 'session' as const }
    await draw({ state: 'running' }, { info: { ...info, account: 'default' } })
    await tell({
      type: 'agents.state',
      complete: true,
      agents: [
        {
          ...two,
          accounts: [
            { ...two.accounts[0]!, plan: 'max', limits: [{ ...full, percent: 40 }] },
            { ...two.accounts[1]!, limits: [full] },
          ],
        } as Agent,
      ],
    })
    await wait()
    await choose(chip())
    expect(rows().map((row) => row.querySelector('.f-meter__value')?.textContent)).toEqual([
      '40% used',
      '100% used',
    ])
    expect(rows()[0]!.textContent).toContain('Max')
    expect(rows()[1]!.querySelector('.f-meter')?.hasAttribute('data-high')).toBe(true)
    expect(document.body.textContent).toContain('Takes over after this turn')
  })

  it('takes a pick back with the account the chat is on', async () => {
    await show('running', { nextAccount: 'work' })
    await choose(chip())
    await choose(rows()[0]!)
    expect(setups()).toEqual([
      { type: 'chat.setup', chat: expect.any(String), setup: { account: 'default' } },
    ])
  })

  it('shows the new one at once where nothing runs', async () => {
    await show('idle', { nextAccount: 'work' })
    expect(chip().title).toBe('Work')
    await choose(chip())
    expect(action()).toBeUndefined()
  })
})

describe('the accounts of the other agents', () => {
  const other = {
    ...agent,
    id: 'codex',
    name: 'Codex',
    accounts: [
      { ...agent.accounts[0]!, email: 'me@example.com' },
      { ...agent.accounts[0]!, id: 'work', builtIn: false, label: 'Work' },
      { ...agent.accounts[0]!, id: 'out', builtIn: false, label: 'Out', signedIn: false },
    ],
    models: [{ id: 'gpt', name: 'GPT', default: true, efforts: ['low', 'high'] }],
  } as Agent
  const chip = () => document.querySelector<HTMLButtonElement>('.yl-chat__chip--account')!
  const rows = () => [...document.querySelectorAll<HTMLElement>('[role="option"]')]
  const press = async (on: HTMLElement) => {
    await act(async () => on.click())
    await wait()
  }

  it('stand under those of the chat’s own, and picking one moves the chat there', async () => {
    await draw({ state: 'idle' }, { info: { ...info, account: 'default' } })
    await tell({ type: 'agents.state', complete: true, agents: [agent, other] })
    await wait()
    await press(chip())
    expect(document.body.textContent).toContain('Codex')
    // One that is signed out can't be picked, so it isn't there.
    expect(rows()).toHaveLength(3)
    await press(rows()[2]!)
    expect(sent.filter((one) => one.type === 'chat.setup')).toEqual([
      {
        type: 'chat.setup',
        chat: expect.any(String),
        setup: expect.objectContaining({ agent: 'codex', model: 'gpt', account: 'work' }),
      },
    ])
  })

  it('stand in a new chat’s menu too, which begins there then', async () => {
    await act(async () => root.render(<Composer />))
    await tell({ type: 'agents.state', complete: true, agents: [agent, other] })
    await wait()
    await press(chip())
    await press(rows()[2]!)
    expect(chip().title).toBe('Work')
    await press(chip())
    expect(rows().map((row) => row.getAttribute('aria-selected'))).toEqual([
      'false',
      'true',
      'false',
    ])
  })
})

describe('the account of a new chat', () => {
  const two = {
    ...agent,
    accounts: [
      { ...agent.accounts[0]!, email: 'me@example.com' },
      { ...agent.accounts[0]!, id: 'work', builtIn: false, label: 'Work' },
    ],
  } as Agent

  it('goes by its name from the start, and goes along when Settings picks another', async () => {
    await act(async () => root.render(<Composer />))
    await tell({ type: 'agents.state', complete: true, agents: [two] })
    await wait()
    const chip = () => document.querySelector<HTMLButtonElement>('.yl-chat__chip--account')!
    expect(chip().textContent).toContain('me')
    await tell({ type: 'agents.state', complete: true, agents: [{ ...two, active: 'work' }] })
    await wait()
    expect(chip().title).toBe('Work')
    // Pressing the one in use is no choice of its own: the chat still goes along.
    await act(async () => chip().click())
    await wait()
    const own = [...document.querySelectorAll<HTMLElement>('[role="option"]')]
    expect(own).toHaveLength(2)
    await act(async () => own[1]!.click())
    await wait()
    await tell({ type: 'agents.state', complete: true, agents: [two] })
    await wait()
    expect(chip().title).toBe('me')
  })
})

describe('a picture for an agent that takes none', () => {
  it('is said over the box as soon as it is in', async () => {
    const pi = { ...agent, id: 'pi', name: 'Pi', can: { images: false } } as Agent
    await draw({ agent: 'pi' }, { info: { ...info, setup: { ...info.setup, agent: 'pi' } } })
    await tell({ type: 'agents.state', complete: true, agents: [pi] })
    expect(note()).toBe('')
    await paste([png()])
    expect(note()).toBe('Pi takes no pictures here. It gets only their names.')
    await act(async () => chips()[0]!.querySelector<HTMLElement>('.yl-inline__remove')!.click())
    await wait(20)
    expect(note()).toBe('')
  })

  it('says nothing for an agent that takes them', async () => {
    await draw()
    await paste([png()])
    expect(note()).toBe('')
  })
})

describe('what is chosen for every new chat', () => {
  const HAIKU = { key: 'claude:haiku', name: 'Haiku' }
  const two = {
    ...agent,
    models: [...agent.models!, { id: 'haiku', name: 'Haiku', efforts: ['low', 'high'] }],
  } as Agent
  const model = () => shell.querySelector('.yl-chat__part--model')?.getAttribute('aria-label')
  const effort = () => shell.querySelector('.nd-effort-trigger')?.getAttribute('aria-label')
  const mode = () => shell.querySelector('.yl-chat__btn--mode')?.getAttribute('aria-label')
  const runs = () => shell.querySelector('[aria-label^="Runs: "]')?.getAttribute('aria-label')
  const known = () => tell({ type: 'agents.state', complete: true, agents: [two] })

  it('holds in a new box, whatever was picked last', async () => {
    rememberChatModel('claude:opus')
    setFixed({ model: HAIKU, effort: 'low', mode: 'full' })
    await draw(null)
    await known()
    expect(model()).toBe('Model: Haiku')
    expect(effort()).toBe('Effort: Low')
    expect(mode()).toBe('Permissions: Full access')
  })

  it('reaches a new chat’s box that is open already, and leaves a chat alone', async () => {
    await draw(null)
    await known()
    expect(model()).toBe('Model: Opus')
    await act(async () => setFixed({ model: HAIKU, effort: 'low', mode: 'full' }))
    expect(model()).toBe('Model: Haiku')
    expect(effort()).toBe('Effort: Low')
    expect(mode()).toBe('Permissions: Full access')
    await act(async () => setFixed({ model: undefined, effort: undefined, mode: undefined }))
    expect(model()).toBe('Model: Opus')
    expect(mode()).toBe('Permissions: Ask first')

    await act(async () => root.unmount())
    root = createRoot(shell)
    await act(async () => setFixed({ model: HAIKU, effort: 'low', mode: 'full' }))
    await draw()
    await known()
    expect(model()).toBe('Model: Opus')
    expect(effort()).toBe('Effort: High')
    expect(mode()).toBe('Permissions: Ask first')
  })

  it('starts in a worktree where that is chosen', async () => {
    await draw(null)
    expect(runs()).toBe('Runs: Local')
    await act(async () => setFixed({ place: 'worktree' }))
    expect(runs()).toBe('Runs: Worktree')
  })
})

describe('New chat carrying an earlier chat on', () => {
  const EARLIER = { ...chatOf({ title: 'Hero copy' }), id: 'earlier' }
  const from = () => messages().map((one) => ('from' in one ? one.from : undefined))

  it('says which one, gives it with the first message, and starts the next one fresh', async () => {
    await draw(null)
    await tell({ type: 'chat.list', chats: [EARLIER] })
    await act(async () => carryOn('earlier'))
    expect(note()).toBe('Carries on from “Hero copy”Start fresh')
    await type('Do the same here')
    await press('Enter')
    expect(said()).toEqual(['Do the same here'])
    expect(from()).toEqual(['earlier'])
    expect(note()).toBe('')
    await type('Something else')
    await press('Enter')
    expect(from()).toEqual(['earlier', undefined])
  })

  it('starts fresh when asked to, with the box ready to type in', async () => {
    await draw(null)
    await tell({ type: 'chat.list', chats: [EARLIER] })
    await act(async () => carryOn('earlier'))
    await act(async () => shell.querySelector<HTMLElement>('.yl-chat__note button')!.click())
    expect(note()).toBe('')
    expect(document.activeElement).toBe(field)
    await type('Hello')
    await press('Enter')
    expect(from()).toEqual([undefined])
  })

  it('is nothing to the box of a chat that is open', async () => {
    await tell({ type: 'chat.list', chats: [EARLIER] })
    await act(async () => carryOn('earlier'))
    await draw()
    expect(note()).toBe('')
    await type('Go on')
    await press('Enter')
    expect(from()).toEqual([undefined])
    await act(async () => startFresh())
  })
})

describe('a picked skill or MCP server', () => {
  const list = (kind: 'skills' | 'servers', token: string, description = '') =>
    learn({
      cwd: 'E:/p',
      agent: 'claude',
      kind,
      items: [{ id: token, name: token.slice(1), token, description, scope: 'Personal' }],
    })
  const names = () => chips().map((chip) => chip.dataset['words'])

  it('is a chip once its name is written, and goes as its words', async () => {
    await act(async () => list('skills', '$pdf', 'Reads and writes PDFs'))
    await draw()
    await type('use $pdf')
    // Still being typed: it may go on.
    expect(names()).toEqual([])
    await type('use $pdf ')
    expect(names()).toEqual(['$pdf'])
    expect(chips()[0]!.title).toBe('pdf · Skill\nReads and writes PDFs')
    await press('Enter')
    expect(said()).toEqual(['use $pdf '])
    expect(usedLately()[0]).toBe('$pdf')
  })

  it('stays words where nobody has it, or it is a price', async () => {
    await act(async () => list('skills', '$pdf'))
    await draw()
    await type('echo $HOME costs $5 and a$pdf ')
    expect(names()).toEqual([])
  })

  it('is sent with the full stop behind it, not turned into a file of a like name', async () => {
    await act(async () => list('servers', '@src'))
    await draw()
    const files = () => document.querySelector('.yl-mention:not([data-closing])')
    await type('write it down in @app.')
    expect(files()?.textContent).toContain('app.ts')
    await type('write it down in @src.')
    expect(files()).toBeNull()
    // A file whose name goes on from there is still found.
    await type('write it down in @src.ts')
    expect(files()).not.toBeNull()
    await type('write it down in @src.')
    await press('Enter')
    expect(said()).toEqual(['write it down in @src.'])
  })

  it('is taken out whole with Backspace', async () => {
    await act(async () => list('servers', '@linear'))
    await draw()
    await type('ask @linear ')
    const box = document.createRange()
    box.setStartAfter(chips()[0]!)
    box.collapse(true)
    getSelection()!.removeAllRanges()
    getSelection()!.addRange(box)
    await press('Backspace')
    await wait(20)
    expect(names()).toEqual([])
    expect(field.textContent!.trim()).toBe('ask')
  })

  it('is out of the way of what is typed while it leaves', async () => {
    await act(async () => list('servers', '@linear'))
    await draw()
    await type('ask @linear now')
    const behind = document.createRange()
    behind.setStartAfter(chips()[0]!)
    behind.collapse(true)
    getSelection()!.removeAllRanges()
    getSelection()!.addRange(behind)
    let folded = () => {}
    const still = Element.prototype.animate
    Element.prototype.animate = () =>
      ({ finished: new Promise<void>((done) => (folded = done)), cancel() {} }) as never
    await press('Backspace')
    expect(names()).toEqual(['@linear'])
    await press('x')
    expect(names()).toEqual([])
    document.execCommand('insertText', false, 'x')
    folded()
    await wait()
    Element.prototype.animate = still
    expect(field.textContent).toBe('ask xnow')
  })

  it('is a chip again in a draft that comes back, also when it is known only later', async () => {
    await draw()
    await type('ask @figma about it')
    expect(names()).toEqual([])
    await act(async () => root.render(null))
    boxes.clear()
    await draw()
    expect(field.textContent).toBe('ask @figma about it')
    await act(async () => list('servers', '@figma'))
    expect(names()).toEqual(['@figma'])
    expect(keptDraft(chatOf().id)).toBe('ask @figma about it')
  })

  it('is copied as its words', async () => {
    await act(async () => list('servers', '@linear'))
    await draw()
    await type('ask @linear about it')
    const all = document.createRange()
    all.selectNodeContents(field)
    getSelection()!.removeAllRanges()
    getSelection()!.addRange(all)
    let copied = ''
    const event = new Event('copy', { bubbles: true, cancelable: true })
    Object.defineProperty(event, 'clipboardData', {
      value: { setData: (_type: string, words: string) => (copied = words) },
    })
    field.dispatchEvent(event)
    expect(copied).toBe('ask @linear about it')
  })
})
