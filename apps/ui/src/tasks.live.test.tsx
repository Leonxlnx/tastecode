// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ChatItem, ChatTask, ClientMessage, HostMessage } from '@yolren/contracts'

const sent: ClientMessage[] = []
const listeners = new Set<(message: HostMessage) => void>()
vi.mock('./running', () => ({ drawRunning: () => {} }))
vi.mock('./host', () => ({
  host: {
    demo: false,
    engine: true,
    available: true,
    send: (message: ClientMessage) => sent.push(message),
    on: (listener: (message: HostMessage) => void) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  },
}))

// The rows' own motion is Flipping's (Flipping.test.tsx); this window has none.
vi.mock('./flip', () => ({ play: () => {}, snapshot: () => new Map() }))
const tabs: unknown[] = []
vi.mock('./tabAsk', () => ({ askTab: (tab: unknown) => void tabs.push(tab) }))
const jumps: unknown[] = []
vi.mock('./chat/navigator', () => ({
  askJump: (chat: string, item: string) => void jumps.push([chat, item]),
}))

/** The chats this window holds: which one is open, and what of it is here. */
const chats = {
  open: null as string | null,
  held: {} as Record<string, { state: string; items?: ChatItem[]; tasks?: ChatTask[] }>,
  asked: [] as string[],
}
let looked = 0
const NO_CHATS: never[] = []
const listed = (id: string | null) =>
  id === 'th1' || (id !== null && chats.held[id])
    ? { id, title: id === 'th1' ? 'Small game' : 'Other', state: chats.held[id!]?.state ?? 'idle' }
    : null
vi.mock('./chat/store', () => ({
  useSummary: (id: string | null) => {
    looked += 1
    return listed(id)
  },
  useCurrentChat: () => chats.open,
  currentChat: () => chats.open,
  useChatInfo: (id: string | null) => (id ? { tasks: chats.held[id]?.tasks ?? [] } : null),
  chatNow: (id: string) => {
    const items = chats.held[id]?.items
    return { summary: listed(id) ?? undefined, ...(items ? { data: { loaded: true, items } } : {}) }
  },
  openChat: (id: string) => void chats.asked.push(`open ${id}`),
  readAhead: (id: string) => void chats.asked.push(`ahead ${id}`),
  useChats: () => NO_CHATS,
  useSideChats: () => NO_CHATS,
  chatData: () => ({ items: [] }),
  useChat: () => ({ items: [], loaded: true }),
  wordsOf: () => '',
  took: (ms: number) => `${Math.round(ms / 1000)}s`,
  count: String,
}))

const { clearFinished, keyOf, look, oneLine, shownLine, SHOWN_MAX, stopTask, useTasks } =
  await import('./tasks')
const { TasksPane } = await import('./panel/Tasks')

const tell = (message: HostMessage) => act(() => listeners.forEach((listener) => listener(message)))
const row = {
  threadId: 'th1',
  id: 'b1',
  description: 'python -m http.server 8765',
  chat: 'Small game',
  startedAt: Date.now() - 5_000,
}

let root: ReturnType<typeof createRoot> | undefined
afterEach(() => {
  act(() => root?.unmount())
  root = undefined
  document.body.innerHTML = ''
  tell({ type: 'tasks.list', tasks: [] })
  act(() => clearFinished())
  chats.open = null
  chats.held = {}
  chats.asked = []
})

function pane() {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  const box = document.createElement('div')
  document.body.append(box)
  root = createRoot(box)
  act(() => root!.render(<TasksPane active={false} />))
  return box
}
/** The list as it reads from the top: its group lines and its commands. */
const read = (box: HTMLElement) =>
  [...box.querySelectorAll('.yl-tasks__head, .yl-task__command')].map((one) =>
    one.textContent!.replace('Clear finished', '').trim(),
  )
const command = (id: string, more: Partial<Extract<ChatItem, { kind: 'tool' }>>): ChatItem => ({
  id,
  kind: 'tool',
  tool: 'run',
  name: 'shell',
  title: 'Run',
  state: 'running',
  ...more,
})

describe('the Background tasks tool in the app', () => {
  it('shows what an agent left running, and stops it through the server', async () => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    const box = document.createElement('div')
    document.body.append(box)
    root = createRoot(box)
    act(() => root!.render(<TasksPane active={false} />))
    // It asks the server for the list once something shows it.
    expect(sent.filter((one) => one.type.startsWith('tasks.'))).toEqual([{ type: 'tasks.watch' }])
    // Until the first list came, it doesn't claim that nothing runs.
    expect(box.querySelector('.yl-pane__body')?.textContent).toBe('')
    tell({ type: 'tasks.list', tasks: [] })
    expect(box.textContent).toContain('Nothing running')

    tell({ type: 'tasks.list', tasks: [row] })
    expect(box.textContent).toContain('python -m http.server 8765')
    expect(box.textContent).toContain('Small game')
    expect(read(box)).toEqual(['Running now 1', 'Local server'])
    // It says what it is, and beside no open chat whose it is.
    expect(box.querySelector('.f-work__facts')!.textContent).toBe(
      'Background task · python -m http.server 8765',
    )
    expect(box.querySelector('.f-work__chatname')!.textContent).toBe('Small game')

    const stop = box.querySelector<HTMLButtonElement>('.f-work__tool')!
    expect(stop.getAttribute('aria-label')).toBe('Stop Local server')
    act(() => stop.click())
    expect(sent.at(-1)).toEqual({ type: 'tasks.stop', threadId: 'th1', taskId: 'b1' })

    // The server's next list no longer has it: it ended by the Stop.
    tell({ type: 'tasks.list', tasks: [] })
    expect(box.textContent).toContain('Stopped')
    expect(box.querySelector('.f-work__tool')).toBeNull()
  })

  it('opens a row to its facts, which lead to the chat while that is still in the list', () => {
    const gone = { ...row, threadId: 'gone', id: 'b5', description: 'left behind' }
    tell({ type: 'tasks.list', tasks: [{ ...row, id: 'b4', description: 'pnpm dev' }, gone] })
    const box = pane()
    const press = (command: string) => {
      const main = [...box.querySelectorAll<HTMLButtonElement>('.yl-task__main')].find((one) =>
        one.textContent!.includes(command),
      )!
      act(() => main.click())
      return main.closest('.yl-task')!
    }
    const opened = press('pnpm dev')
    expect(opened.querySelector('.yl-task__detail')!.textContent).toContain('isn’t kept here')
    act(() => opened.querySelector<HTMLButtonElement>('.yl-task__show')!.click())
    expect(tabs).toEqual([{ page: 'chat:th1' }])
    expect(press('left behind').querySelector('.yl-task__show')).toBeNull()
  })

  it('has what runs now on top, the open chat’s first, and what ended under it, newest first', () => {
    const at = Date.now()
    const ran = (id: string, threadId: string, started: number) => ({
      ...row,
      threadId,
      id,
      description: id,
      chat: threadId === 'th1' ? 'Small game' : 'Other',
      startedAt: started,
    })
    const all = [
      ran('old here', 'th1', at - 9_000),
      ran('old there', 'th2', at - 8_000),
      ran('new here', 'th1', at - 7_000),
      ran('first server', 'th2', at - 6_000),
      ran('second server', 'th1', at - 5_000),
    ]
    chats.open = 'th1'
    tell({ type: 'tasks.list', tasks: all })
    const box = pane()
    expect(read(box)).toEqual([
      'Running now 5',
      'second server',
      'new here',
      'old here',
      'first server',
      'old there',
    ])
    expect([...box.querySelectorAll('.f-work__chat')].map((one) => one.textContent)).toEqual([
      'This chat3',
      'Other2',
    ])
    act(() => box.querySelector<HTMLButtonElement>('button.f-work__chatline')!.click())
    expect(tabs.at(-1)).toEqual({ page: 'chat:th2' })
    // They end one after the other: each goes under what runs, over what ended before it.
    vi.useFakeTimers({ now: at + 1_000 })
    for (const left of [all.slice(1), all.slice(2), all.slice(3)]) {
      vi.setSystemTime(Date.now() + 1_000)
      tell({ type: 'tasks.list', tasks: left })
    }
    vi.useRealTimers()
    expect(read(box)).toEqual([
      'Running now 2',
      'second server',
      'first server',
      'This chat Today',
      'new here',
      'old here',
      'Other chats Today',
      'old there',
    ])
    // A group is named by its line alone, not also by the button that stands in it.
    expect([...box.querySelectorAll('h3')].map((one) => one.textContent)).toEqual([
      'Running now 2',
      'This chat Today',
      'Other chats Today',
    ])
    // A row of another chat says which.
    const there = [...box.querySelectorAll('.yl-task')].at(-1)!
    expect(there.querySelector('.f-work__facts')!.textContent).toContain('Other')
  })

  it('shows a long command of the open chat as it runs, with what it prints and how it ended', () => {
    const at = Date.now()
    chats.open = 'th1'
    const item = command('step1', {
      full: '"C:\\Program Files\\PowerShell\\7\\pwsh.exe" -Command "cd ../site; pnpm test"',
      at: at - 60_000,
      output: ' RUN v4\n ✓ host/flush.test.ts (6 tests)\n\n',
    })
    chats.held = {
      th1: {
        state: 'running',
        items: [command('quick', { detail: 'git status', at: at - 2_000 }), item],
      },
    }
    const box = pane()
    tell({ type: 'tasks.list', tasks: [] })
    expect(read(box)).toEqual(['Running now 1', 'Tests'])
    expect(box.querySelector('.f-work__facts')!.textContent).toBe('Command · pnpm test')
    expect(box.querySelector('.f-work__line')!.textContent).toBe('✓ host/flush.test.ts (6 tests)')
    // It ends with the turn, not by itself: no Stop of its own.
    expect(box.querySelector('.f-work__tool')).toBeNull()

    act(() => box.querySelector<HTMLButtonElement>('.yl-task__main')!.click())
    // All of what ran, without the shell it went through.
    expect(box.querySelector('.yl-task__all')!.textContent).toBe('cd ../site; pnpm test')
    expect(box.querySelector('.yl-task__out')!.textContent).toContain('RUN v4')
    act(() => box.querySelector<HTMLButtonElement>('.yl-task__show')!.click())
    expect(jumps).toEqual([['th1', 'step1']])

    chats.held['th1']!.items = [
      {
        ...item,
        state: 'failed',
        ms: 61_000,
        exit: 1,
        why: 'AssertionError: 2 is not 1',
      } as ChatItem,
    ]
    act(() => look())
    expect(read(box)).toEqual(['This chat Today', 'Tests'])
    expect(box.querySelector('[data-end="failed"]')!.textContent).toMatch(/^Failed · \d+s$/)
    expect(box.querySelector('.f-work__line')!.textContent).toBe('AssertionError: 2 is not 1')
    expect(box.querySelector('.yl-task__facts')!.textContent).toContain('Exit code 1')
  })

  it('draws only the row of the task that printed, however many the list holds', () => {
    chats.open = 'th1'
    const item = command('step30', { detail: 'pnpm watch', at: Date.now() - 60_000 })
    chats.held = { th1: { state: 'running', items: [item] } }
    const many = Array.from({ length: 10 }, (_, n) => ({ ...row, id: `kept${n}` }))
    const box = pane()
    tell({ type: 'tasks.list', tasks: many })
    tell({ type: 'tasks.list', tasks: [] })
    expect(box.querySelectorAll('.yl-task')).toHaveLength(11)
    looked = 0
    chats.held['th1']!.items = [{ ...item, output: 'built in 2s' } as ChatItem]
    act(() => look())
    expect(box.textContent).toContain('built in 2s')
    // The tab itself asks once, and the one row.
    expect(looked).toBe(2)
    chats.held['th1']!.items = [{ ...item, state: 'done' } as ChatItem]
    act(() => look())
  })

  it('goes on with a command its turn left running, as the same row', () => {
    const at = Date.now()
    chats.open = 'th1'
    const item = command('step2', { detail: 'pnpm dev', at: at - 60_000 })
    chats.held = { th1: { state: 'running', items: [item] } }
    const box = pane()
    act(() => look())
    // The turn ended; the server's word that it runs on comes a moment after.
    chats.held = { th1: { state: 'idle', items: [item] } }
    act(() => look())
    expect(read(box)).toEqual(['Running now 1', 'Dev server'])
    const left = { ...row, id: 'step2', description: 'pnpm dev', startedAt: at }
    tell({ type: 'tasks.list', tasks: [left] })
    expect(read(box)).toEqual(['Running now 1', 'Dev server'])
    expect(box.querySelector('.f-work__tool')).not.toBeNull()
    tell({ type: 'tasks.list', tasks: [] })
    expect(box.querySelector('.yl-task__when')!.textContent).toMatch(/^Ended · \d+s$/)
    // Listed again after all: it runs.
    tell({ type: 'tasks.list', tasks: [left] })
    expect(read(box)).toEqual(['Running now 1', 'Dev server'])
  })

  it('reads what an ended task printed from its chat once its row is opened', () => {
    chats.held = { th1: { state: 'idle' } }
    tell({ type: 'tasks.list', tasks: [{ ...row, id: 'step3', description: 'pnpm build' }] })
    tell({ type: 'tasks.list', tasks: [] })
    const box = pane()
    act(() => box.querySelector<HTMLButtonElement>('.yl-task__main')!.click())
    expect(chats.asked).toEqual(['ahead th1'])
    // Until it was read, nothing is claimed about it.
    expect(box.querySelector('.yl-task__none')).toBeNull()
    chats.held = {
      th1: {
        state: 'idle',
        items: [
          command('step3', { detail: 'pnpm build', state: 'done', output: 'built in 3.81s' }),
        ],
      },
    }
    act(() => look())
    expect(box.querySelector('.yl-task__out')!.textContent).toBe('built in 3.81s')
  })

  it('keeps the row that is read further down where it is as others come and go over it', () => {
    const many = Array.from({ length: 12 }, (_, n) => ({
      ...row,
      id: `past${n}`,
      description: `past ${n}`,
      startedAt: Date.now() - 20_000 + n,
    }))
    tell({ type: 'tasks.list', tasks: many })
    for (let n = 1; n <= many.length; n++) tell({ type: 'tasks.list', tasks: many.slice(n) })
    const box = pane()
    const body = box.querySelector<HTMLElement>('.yl-pane__body')!
    // Each row and group line is 40 high, one under the other.
    const place = vi
      .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
      .mockImplementation(function (this: HTMLElement) {
        const at = [...body.querySelectorAll('[data-flip]')].indexOf(this)
        const top = at < 0 ? 0 : at * 40 - body.scrollTop
        return { top, bottom: top + 40, left: 0, width: 400, height: 40 } as DOMRect
      })
    body.scrollTop = 170
    const seen = [...body.querySelectorAll<HTMLElement>('[data-past]')][4]!
    const before = seen.getBoundingClientRect().top
    // One begins: its row, its chat's line and its group's come in above.
    tell({ type: 'tasks.list', tasks: [{ ...row, id: 'fresh', description: 'fresh' }] })
    expect(body.scrollTop).toBe(290)
    expect(seen.getBoundingClientRect().top).toBe(before)
    // It ends and goes under the line of the day.
    tell({ type: 'tasks.list', tasks: [] })
    expect(seen.getBoundingClientRect().top).toBe(before)
    // At the top, what is new is seen.
    body.scrollTop = 0
    tell({ type: 'tasks.list', tasks: [{ ...row, id: 'fresher', description: 'fresher' }] })
    expect(body.scrollTop).toBe(0)
    place.mockRestore()
  })

  it('has the to-do list of the open chat, with the step it is at marked', () => {
    chats.open = 'th1'
    const items = [
      { text: 'Find the bug', state: 'done' },
      { text: 'Fix it', state: 'running' },
      { text: 'Run the tests', state: 'pending' },
    ] as ChatTask[]
    chats.held = { th1: { state: 'running', items: [], tasks: items } }
    tell({ type: 'tasks.list', tasks: [row] })
    const box = pane()
    expect(read(box)).toEqual(['Running now 1', 'Local server', 'To do 1 of 3'])
    expect(box.querySelector('[aria-current="step"]')!.textContent).toBe('Fix it')
    // The bar draws what the line says: read out too, its number would stand in the line's name.
    expect(box.querySelector<HTMLElement>('.yl-limit__fill')!.style.width).toMatch(/^33/)
    expect(box.querySelector('.yl-limit__track')!.getAttribute('aria-hidden')).toBe('true')
  })

  it('says that it is stopping one, and why a Stop did nothing', () => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    tell({ type: 'tasks.list', tasks: [{ ...row, id: 'b3', description: 'npm start' }] })
    const box = document.createElement('div')
    document.body.append(box)
    root = createRoot(box)
    act(() => root!.render(<TasksPane active={false} />))
    const press = () =>
      act(() => box.querySelector<HTMLButtonElement>('[aria-label="Stop Dev server"]')!.click())
    press()
    expect(box.textContent).toContain('Stopping…')
    tell({ type: 'tasks.stopFailed', threadId: 'th1', taskId: 'b3', error: 'It did not stop.' })
    expect(box.querySelector('[role="alert"]')?.textContent).toBe('It did not stop.')
    expect(box.textContent).not.toContain('Stopping…')
    // Pressed again, the old reason goes; the task then ends as stopped.
    press()
    expect(box.querySelector('[role="alert"]')).toBeNull()
    tell({ type: 'tasks.list', tasks: [] })
    expect(box.querySelector('.yl-task__when')!.textContent).toMatch(/^Stopped · \d+s/)
  })

  it('leaves one that was stopped where it is, while its step still says it runs', () => {
    const at = Date.now()
    chats.open = 'th1'
    chats.held = {
      th1: { state: 'running', items: [command('b5', { detail: 'npm start', at: at - 60_000 })] },
    }
    tell({ type: 'tasks.list', tasks: [{ ...row, id: 'b5', description: 'npm start' }] })
    const box = pane()
    act(() => box.querySelector<HTMLButtonElement>('.f-work__tool')!.click())
    tell({ type: 'tasks.list', tasks: [] })
    act(() => look())
    expect(read(box)).toEqual(['This chat Today', 'Dev server'])
    expect(box.querySelector('.yl-task__when')!.textContent).toMatch(/^Stopped/)
  })

  it('says that a command ended well also where the turn before was stopped', () => {
    const at = Date.now()
    chats.open = 'th1'
    const turn = (id: string) =>
      ({ id, kind: 'turn', state: 'stopped', ms: 1, files: [] }) as ChatItem
    const item = command('step8', { detail: 'pnpm test', at: at - 60_000 })
    chats.held = { th1: { state: 'running', items: [turn('t1'), item] } }
    const box = pane()
    tell({ type: 'tasks.list', tasks: [] })
    // Not every agent says how long a command took.
    chats.held['th1']!.items = [turn('t1'), { ...item, state: 'done' } as ChatItem]
    act(() => look())
    expect(box.querySelector('.yl-task__when')!.textContent).toMatch(/^Done/)
  })

  it('has a command that was moved to the background while it ran once, from its start', () => {
    const at = Date.now()
    chats.open = 'th1'
    const item = command('call9', { detail: 'pnpm dev', at: at - 60_000 })
    chats.held = { th1: { state: 'running', items: [item] } }
    const box = pane()
    tell({ type: 'tasks.list', tasks: [] })
    expect(read(box)).toEqual(['Running now 1', 'Dev server'])
    chats.held['th1']!.items = [
      { ...item, state: 'done', output: 'Command running in background with ID: b9.' } as ChatItem,
    ]
    tell({
      type: 'tasks.list',
      tasks: [{ ...row, id: 'b9', description: 'The dev server', startedAt: at }],
    })
    act(() => look())
    expect(read(box)).toEqual(['Running now 1', 'The dev server'])
    expect(box.querySelector('.f-work__tool')).not.toBeNull()
  })

  it('reads a script of several lines for what it runs', () => {
    chats.open = 'th1'
    const script = "# all browsers\n$env:CI = '1'\nnode scripts/browsers.mjs"
    const item = command('step10', { full: script, at: Date.now() - 60_000 })
    chats.held = { th1: { state: 'running', items: [item] } }
    const box = pane()
    tell({ type: 'tasks.list', tasks: [] })
    expect(read(box)).toEqual(['Running now 1', 'node scripts/browsers.mjs'])
    act(() => box.querySelector<HTMLButtonElement>('.yl-task__main')!.click())
    expect(box.querySelector('.yl-task__all')!.textContent).toBe(script)
    chats.held['th1']!.items = [{ ...item, state: 'done' } as ChatItem]
    act(() => look())
  })

  it('names what runs in a folder, not the way there', () => {
    const description = 'cd "/srv/other site" && npm start'
    tell({ type: 'tasks.list', tasks: [{ ...row, id: 'b6', description }] })
    const box = pane()
    expect(read(box)).toEqual(['Running now 1', 'Dev server'])
    expect(box.querySelector('.yl-task__command')!.getAttribute('title')).toBe(description)
  })

  it('lets the tasks of a chat go with it when the chat is deleted', () => {
    const [ended, runs] = ['b20', 'b21'].map((id) => ({ ...row, threadId: 'gone1', id }))
    const other = { ...row, id: 'b22', description: 'pnpm build' }
    const box = pane()
    tell({ type: 'tasks.list', tasks: [ended!, { ...runs!, description: 'pnpm dev' }, other] })
    tell({ type: 'tasks.list', tasks: [{ ...runs!, description: 'pnpm dev' }] })
    // One that was kept after all keeps its tasks.
    tell({ type: 'chat.deleted', chat: 'gone1', gone: false })
    expect(read(box)).toContain('Local server')
    // What still runs can be stopped until the server says that it ended.
    tell({ type: 'chat.deleted', chat: 'gone1', gone: true })
    expect(read(box)).toEqual(['Running now 1', 'Dev server', 'Today', 'Build'])
    tell({ type: 'tasks.list', tasks: [] })
    expect(read(box)).toEqual(['Today', 'Build'])
  })

  it('says how a task of any chat ended, and only that it did where nobody said how', () => {
    const at = Date.now()
    const other = { threadId: 'th9', chat: 'Other', startedAt: at - 48_000 }
    const run = (id: string) => ({ ...other, id, description: `run ${id}` })
    const all = ['good', 'bad', 'cut', 'open'].map(run)
    const end = (id: string, more: object) => ({ threadId: 'th9', id, endedAt: at, ...more })
    const box = pane()
    tell({ type: 'tasks.list', tasks: all })
    const output = 'FAIL a.test.ts\n2 failed'
    const bad = end('bad', { how: 'failed', code: 1, why: '2 failed', output })
    tell({
      type: 'tasks.list',
      tasks: [],
      ended: [end('good', { how: 'done', code: 0 }), bad, end('cut', { how: 'stopped' })],
    })
    const rowOf = (name: string) =>
      [...box.querySelectorAll<HTMLElement>('.yl-task')].find(
        (one) => one.querySelector('.yl-task__command')!.textContent === `run ${name}`,
      )!
    const says = (name: string) => rowOf(name).querySelector('.yl-task__when')!.textContent
    expect(says('good')).toMatch(/^Done · \d+s$/)
    expect(says('bad')).toMatch(/^Failed · \d+s$/)
    expect(rowOf('bad').querySelector('[title="2 failed"]')).not.toBeNull()
    expect(says('cut')).toMatch(/^Stopped · \d+s$/)
    expect(says('open')).toMatch(/^Ended · \d+s$/)
    // Its last lines are there without its chat.
    act(() => rowOf('bad').querySelector<HTMLElement>('.yl-task__main')!.click())
    expect(rowOf('bad').querySelector('.yl-task__out')!.textContent).toContain('FAIL a.test.ts')
    expect(rowOf('bad').querySelector('.yl-task__facts')!.textContent).toContain('Exit code 1')

    // The agent said it a moment late, and then took it back.
    tell({ type: 'tasks.list', tasks: [], ended: [end('open', { how: 'done' })] })
    expect(says('open')).toMatch(/^Done · \d+s$/)
    tell({ type: 'tasks.list', tasks: [], ended: [end('open', {})] })
    expect(says('open')).toMatch(/^Ended · \d+s$/)
    // An end from before this one started, under the same name, says nothing of it.
    tell({ type: 'tasks.list', tasks: [], ended: [{ ...bad, id: 'good', endedAt: at - 90_000 }] })
    expect(says('good')).toMatch(/^Done · \d+s$/)
  })

  it('has what a task printed and how it failed from a row that began as another step’s', () => {
    chats.open = 'th1'
    // The script that started it, whose row it took over: that keeps its id.
    const step = command('s1', { step: 'c1', detail: 'pnpm dev', output: 'port 5173 is taken' })
    chats.held = { th1: { state: 'running', items: [step] } }
    tell({ type: 'tasks.list', tasks: [{ ...row, id: 'c1', description: 'pnpm dev' }] })
    const box = pane()
    act(() => look())
    act(() => box.querySelector<HTMLButtonElement>('.yl-task__main')!.click())
    expect(box.querySelector('.yl-task__out')!.textContent).toBe('port 5173 is taken')
    chats.held['th1']!.items = [
      { ...step, state: 'failed', exit: 1, why: 'port 5173 is taken' } as ChatItem,
    ]
    tell({ type: 'tasks.list', tasks: [] })
    act(() => look())
    expect(box.querySelector('.yl-task__when')!.textContent).toMatch(/^Failed/)
    expect(box.querySelector('.yl-task__facts')!.textContent).toContain('Exit code 1')
  })

  it('keeps the keyboard on the row of a task that ends', () => {
    const box = pane()
    tell({ type: 'tasks.list', tasks: [row, { ...row, id: 'b9', description: 'pnpm dev' }] })
    const main = [...box.querySelectorAll<HTMLButtonElement>('.yl-task__main')].find((one) =>
      one.textContent!.includes('pnpm dev'),
    )!
    main.focus()
    tell({ type: 'tasks.list', tasks: [row] })
    expect(main.closest('.yl-task')!.getAttribute('data-status')).toBe('ended')
    expect(document.activeElement).toBe(main)
  })

  it('does not clear the list by a second press on Stop, as the rows move under it', () => {
    const clock = vi.spyOn(performance, 'now').mockReturnValue(10_000)
    const box = pane()
    tell({ type: 'tasks.list', tasks: [row] })
    act(() => box.querySelector<HTMLButtonElement>('.f-work__tool')!.click())
    tell({ type: 'tasks.list', tasks: [] })
    const press = (detail: number) =>
      act(
        () =>
          void box
            .querySelector('.yl-tasks__clear')!
            .dispatchEvent(new MouseEvent('click', { bubbles: true, detail })),
      )
    clock.mockReturnValue(10_300)
    press(1)
    expect(box.querySelectorAll('.yl-task')).toHaveLength(1)
    clock.mockReturnValue(11_500)
    press(1)
    expect(box.querySelectorAll('.yl-task')).toHaveLength(0)
    clock.mockRestore()
  })

  it('takes one that ended on its own off, without saying that it went well', () => {
    tell({ type: 'tasks.list', tasks: [{ ...row, id: 'b2', description: 'npm run dev' }] })
    tell({ type: 'tasks.list', tasks: [] })
    const seen: ReturnType<typeof useTasks>[] = []
    function Probe() {
      seen.push(useTasks())
      return null
    }
    const box = document.createElement('div')
    root = createRoot(box)
    act(() => root!.render(<Probe />))
    expect(seen.at(-1)!.find((task) => task.command === 'npm run dev')).toMatchObject({
      status: 'ended',
    })
    // A stop for a task that is not running asks nothing.
    const before = sent.length
    stopTask(keyOf('th1', 'b2'))
    expect(sent).toHaveLength(before)
  })

  it('draws the agent’s text as one bounded plain line, with all of it on hover', () => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    // A command padded by 300 spaces and a newline, so a second command would stand apart;
    // a tab, an escape and a right-to-left override ride along.
    const padded = `npm run dev${' '.repeat(300)}\nrm -rf ./build\t\u001b[31m\u202egnp.exe`
    const long = `node serve.js ${'--flag=value '.repeat(60)}`
    tell({
      type: 'tasks.list',
      tasks: [
        { ...row, id: 'pad', description: padded },
        { ...row, id: 'long', description: long },
      ],
    })
    const box = document.createElement('div')
    document.body.append(box)
    root = createRoot(box)
    act(() => root!.render(<TasksPane active={false} />))
    const lines = [...box.querySelectorAll<HTMLElement>('.yl-task[data-status="running"]')].map(
      (task) => task.querySelector<HTMLElement>('.yl-task__command')!,
    )
    const [first, second] = lines
    // One line, single spaces, nothing that steers the eye; as text, never as markup.
    const command = box.querySelector<HTMLElement>('.f-work__facts > code')!
    expect(first!.textContent).toBe('Dev server')
    expect(command.textContent).toBe('npm run dev rm -rf ./build [31m gnp.exe')
    expect(command.children).toHaveLength(0)
    expect(first!.getAttribute('title')).toBe('npm run dev rm -rf ./build [31m gnp.exe')
    // A long one is drawn up to its bound; the hint carries all of it.
    const whole = oneLine(long)
    expect(whole.length).toBeGreaterThan(SHOWN_MAX)
    expect(second!.textContent).toHaveLength(SHOWN_MAX)
    expect(second!.textContent).toBe(shownLine(whole))
    expect(second!.textContent!.endsWith('…')).toBe(true)
    expect(second!.getAttribute('title')).toBe(whole)
    const stops = [...box.querySelectorAll<HTMLElement>('.f-work__tool')]
    expect(stops[1]!.getAttribute('aria-label')).toBe(`Stop ${shownLine(whole)}`)
    tell({ type: 'tasks.list', tasks: [] })
  })

  it('stops the right task when a chat id or a task id holds a colon', () => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    // Two pairs that read the same when joined by a colon.
    const one = { ...row, threadId: 'imported:chat:7', id: 'b:1', description: 'first server' }
    const two = { ...row, threadId: 'imported', id: 'chat:7:b:1', description: 'second server' }
    expect(keyOf(one.threadId, one.id)).not.toBe(keyOf(two.threadId, two.id))
    tell({ type: 'tasks.list', tasks: [one, two] })
    const box = document.createElement('div')
    document.body.append(box)
    root = createRoot(box)
    act(() => root!.render(<TasksPane active={false} />))
    const stop = (label: string) =>
      act(() => box.querySelector<HTMLButtonElement>(`[aria-label="Stop ${label}"]`)!.click())
    stop('second server')
    expect(sent.at(-1)).toEqual({ type: 'tasks.stop', threadId: 'imported', taskId: 'chat:7:b:1' })
    stop('first server')
    expect(sent.at(-1)).toEqual({ type: 'tasks.stop', threadId: 'imported:chat:7', taskId: 'b:1' })
    // Only the one the server took off reads stopped.
    tell({ type: 'tasks.list', tasks: [one] })
    const states = [...box.querySelectorAll<HTMLElement>('.yl-task')]
      .filter((task) => task.querySelector('.yl-task__command')!.textContent!.endsWith('server'))
      .map(
        (task) =>
          `${task.querySelector('.yl-task__command')!.textContent}:${task.dataset['status']}`,
      )
    expect(states).toEqual(['first server:running', 'second server:stopped'])
  })
})
