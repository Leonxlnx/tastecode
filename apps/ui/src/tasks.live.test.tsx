// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ClientMessage, HostMessage } from '@yolren/contracts'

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

const tabs: unknown[] = []
vi.mock('./tabAsk', () => ({ askTab: (tab: unknown) => void tabs.push(tab) }))
vi.mock('./chat/store', () => ({
  useSummary: (id: string | null) => (id === 'th1' ? { id, title: 'Small game' } : null),
}))

const { keyOf, oneLine, shownLine, SHOWN_MAX, stopTask, useTasks } = await import('./tasks')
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
    expect(box.textContent).toContain('1 running')

    const stop = box.querySelector<HTMLButtonElement>('.yl-task__stop')!
    expect(stop.getAttribute('aria-label')).toBe('Stop python -m http.server 8765')
    act(() => stop.click())
    expect(sent.at(-1)).toEqual({ type: 'tasks.stop', threadId: 'th1', taskId: 'b1' })

    // The server's next list no longer has it: it ended by the Stop.
    tell({ type: 'tasks.list', tasks: [] })
    expect(box.textContent).toContain('Stopped')
    expect(box.querySelector('.yl-task__stop')).toBeNull()
  })

  it('leads from a task to its chat, while that is still in the list', () => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    const gone = { ...row, threadId: 'gone', id: 'b5', description: 'left behind' }
    tell({ type: 'tasks.list', tasks: [{ ...row, id: 'b4', description: 'pnpm dev' }, gone] })
    const box = document.createElement('div')
    document.body.append(box)
    root = createRoot(box)
    act(() => root!.render(<TasksPane active={false} />))
    const main = (command: string) =>
      [...box.querySelectorAll<HTMLButtonElement>('.yl-task__main')].find((one) =>
        one.textContent!.includes(command),
      )!
    act(() => main('pnpm dev').click())
    expect(tabs).toEqual([{ page: 'chat:th1' }])
    // It reports no output: nothing says that the row opens.
    expect(main('pnpm dev').hasAttribute('aria-expanded')).toBe(false)
    expect(main('left behind').disabled).toBe(true)
    tell({ type: 'tasks.list', tasks: [] })
  })

  it('says that it is stopping one, and why a Stop did nothing', () => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    tell({ type: 'tasks.list', tasks: [{ ...row, id: 'b3', description: 'npm start' }] })
    const box = document.createElement('div')
    document.body.append(box)
    root = createRoot(box)
    act(() => root!.render(<TasksPane active={false} />))
    const press = () =>
      act(() => box.querySelector<HTMLButtonElement>('[aria-label="Stop npm start"]')!.click())
    press()
    expect(box.textContent).toContain('Stopping…')
    tell({ type: 'tasks.stopFailed', threadId: 'th1', taskId: 'b3', error: 'It did not stop.' })
    expect(box.querySelector('[role="alert"]')?.textContent).toBe('It did not stop.')
    expect(box.textContent).not.toContain('Stopping…')
    // Pressed again, the old reason goes; the task then ends as stopped.
    press()
    expect(box.querySelector('[role="alert"]')).toBeNull()
    tell({ type: 'tasks.list', tasks: [] })
    expect(box.textContent).toContain('Stopped · just now')
  })

  it('takes one that ended on its own off as finished', () => {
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
      status: 'done',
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
    const [first, second] = lines.slice(-2)
    // One line, single spaces, nothing that steers the eye; as text, never as markup.
    expect(first!.textContent).toBe('npm run dev rm -rf ./build [31m gnp.exe')
    expect(first!.children).toHaveLength(0)
    expect(first!.getAttribute('title')).toBe('npm run dev rm -rf ./build [31m gnp.exe')
    // A long one is drawn up to its bound; the hint carries all of it.
    const whole = oneLine(long)
    expect(whole.length).toBeGreaterThan(SHOWN_MAX)
    expect(second!.textContent).toHaveLength(SHOWN_MAX)
    expect(second!.textContent).toBe(shownLine(whole))
    expect(second!.textContent!.endsWith('…')).toBe(true)
    expect(second!.getAttribute('title')).toBe(whole)
    const stops = [...box.querySelectorAll<HTMLElement>('.yl-task__stop')].slice(-2)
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
