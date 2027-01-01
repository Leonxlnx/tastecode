// @vitest-environment happy-dom
import type { ChatHelper, ChatItem, ChatSummary } from '@yolren/contracts'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

const askPanel = vi.hoisted(() => vi.fn())
const heard = vi.hoisted(() => ({ work: [] as unknown[] }))
vi.mock('../features/work/store', async (actual) => ({
  ...(await actual<typeof import('../features/work/store')>()),
  useWork: () => heard.work,
}))
vi.mock('../features/links/open', async (actual) => ({
  ...(await actual<typeof import('../features/links/open')>()),
  askPanel,
}))
vi.mock('../icons', async (actual) => ({
  ...(await actual<typeof import('../icons')>()),
  RunningIcon: () => <i data-running="" />,
  WaitingIcon: () => <i data-waiting="" />,
}))

import { finishedWords, goesOnWords, lostNames, lostWords } from './background-words'
import { GoesOn } from './GoesOn'
import { CONTINUE } from './resume'

const chat = (over: Partial<ChatSummary> = {}): ChatSummary => ({
  id: 'a',
  title: 'A',
  cwd: 'E:/work/app',
  agent: 'codex',
  created: 1,
  updated: 1,
  state: 'idle',
  unread: false,
  ...over,
})
const since = Date.now() - 65_000
const base = { chat: 'a', from: 'A', running: true, at: since, end: 0 }
const helper = (id: string, name: string) => ({
  ...base,
  id,
  helper: { item: id, name, state: 'running', at: since } as ChatHelper,
})
const command = (id: string, line: string) => ({
  ...base,
  id,
  task: { id, command: line, state: 'running', startedAt: since, chat: 'A' },
})
const turn = (cut?: boolean) =>
  ({
    id: 't',
    kind: 'turn',
    state: 'stopped',
    ms: 1,
    files: [],
    ...(cut ? { cut } : {}),
  }) as ChatItem

afterEach(() => {
  cleanup()
  heard.work = []
  vi.clearAllMocks()
})

describe('what a chat goes on with after its turn', () => {
  const helpers = { agents: 2, commands: 1, since: Date.now() - 65_000, busy: true }

  it('counts what runs while the chat rests, and opens to it by name', () => {
    heard.work = [
      helper('h1', 'Read the parser'),
      helper('h2', 'Check the tests'),
      command('c1', 'pnpm dev --filter web'),
      { ...helper('h3', 'Of another chat'), chat: 'b', from: 'B' },
      { ...helper('h4', 'Has ended'), running: false },
    ]
    const { container } = render(
      <GoesOn chat={chat({ background: helpers })} items={[]} onSay={() => {}} />,
    )
    const line = screen.getByRole('button', { name: '2 subagents and 1 command running' })
    expect(line.textContent).toBe('2 subagents1 command1m 5s')
    expect(container.querySelector('[data-running]')).not.toBeNull()
    expect(line.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(line)
    expect(line.getAttribute('aria-expanded')).toBe('true')
    expect(askPanel).not.toHaveBeenCalled()
    const rows = [...container.querySelectorAll<HTMLElement>('.f-goeson__row')]
    const named = rows.map((row) => row.querySelector('.f-goeson__name')!.textContent)
    expect(named).toHaveLength(3)
    // A command by what it does, never as it is written.
    expect(named).toEqual(
      expect.arrayContaining(['Read the parser', 'Check the tests', 'Dev server']),
    )
    fireEvent.click(rows[0]!)
    expect(askPanel).toHaveBeenLastCalledWith({ tool: 'tasks' })
  })

  it('names one that runs alone, and leads to it', () => {
    heard.work = [command('c1', 'pnpm dev --filter web')]
    const alone = { agents: 0, commands: 1, since, busy: true }
    render(<GoesOn chat={chat({ background: alone })} items={[]} onSay={() => {}} />)
    const line = screen.getByRole('button', { name: 'Dev server, 1 command running' })
    expect(line.textContent).toContain('Dev server')
    fireEvent.click(line)
    expect(askPanel).toHaveBeenLastCalledWith({ tool: 'tasks' })
  })

  it('keeps the opened list as they end, and the keyboard in it', () => {
    const [first, second] = [helper('h1', 'Read the parser'), helper('h2', 'Check the tests')]
    const card = (agents: number) => (
      <GoesOn
        chat={chat({ background: { ...helpers, agents, commands: 0 } })}
        items={[]}
        onSay={() => {}}
      />
    )
    heard.work = [first, second]
    const { container, rerender } = render(card(2))
    fireEvent.click(screen.getByRole('button', { name: '2 subagents working' }))
    const row = (name: string) => screen.getByTitle(name).closest('button')!
    row('Check the tests').focus()
    heard.work = [first]
    rerender(card(1))
    const line = container.querySelector<HTMLElement>('.f-goeson__head')!
    expect(document.activeElement).toBe(line)
    expect(line.getAttribute('aria-expanded')).toBe('true')
    expect(container.querySelectorAll('.f-goeson__row')).toHaveLength(1)
    expect(container.querySelector('.yl-acc')!.hasAttribute('inert')).toBe(false)
    // Closed by you, it is one alone again: the next click leads to the panel's list.
    fireEvent.click(line)
    expect(askPanel).not.toHaveBeenCalled()
    fireEvent.click(line)
    expect(askPanel).toHaveBeenLastCalledWith({ tool: 'tasks' })
  })

  it('leads to the panel’s list until the window has heard what runs', () => {
    const { container, rerender } = render(
      <GoesOn chat={chat({ background: helpers })} items={[]} onSay={() => {}} />,
    )
    const line = screen.getByRole('button')
    // The clock of a busy computer may have gone on by a second.
    expect(line.textContent).toMatch(/^2 subagents1 command1m [5-9]s$/)
    expect(line.hasAttribute('aria-expanded')).toBe(false)
    fireEvent.click(line)
    expect(askPanel).toHaveBeenLastCalledWith({ tool: 'tasks' })

    // A command that grew old still runs: said, without the mark of work.
    rerender(
      <GoesOn
        chat={chat({ background: { agents: 0, commands: 1, since: 1, busy: false } })}
        items={[]}
        onSay={() => {}}
      />,
    )
    expect(container.querySelector('[data-running]')).toBeNull()
    fireEvent.click(screen.getByRole('button'))
    expect(askPanel).toHaveBeenLastCalledWith({ tool: 'tasks' })
  })

  it('says that a helper needs you, and opens the list of them', () => {
    const asks = (id: string) => ({
      id: `helper:${id}`,
      kind: 'approval' as const,
      text: 'Beans: Count the beans',
      helper: id,
      since: 1,
    })
    const { container, rerender } = render(
      <GoesOn
        chat={chat({ background: helpers, waiting: [asks('c1')] })}
        items={[]}
        onSay={() => {}}
      />,
    )
    expect(screen.getByRole('button').textContent).toContain('1 subagent needs you')
    expect(container.querySelector('[data-waiting]')).not.toBeNull()
    expect(container.querySelector('[data-running]')).toBeNull()
    fireEvent.click(screen.getByRole('button'))
    expect(askPanel).toHaveBeenLastCalledWith({ tool: 'tasks' })
    rerender(
      <GoesOn
        chat={chat({ background: helpers, waiting: [asks('c1'), asks('c2')] })}
        items={[]}
        onSay={() => {}}
      />,
    )
    expect(screen.getByRole('button').textContent).toContain('2 subagents need you')
  })

  it('leaves the line to the turn while one runs', () => {
    for (const state of ['running', 'waiting'] as const) {
      const { container, unmount } = render(
        <GoesOn
          chat={chat({ state, background: helpers, lost: { count: 1, names: ['pnpm test'] } })}
          items={[]}
          onSay={() => {}}
        />,
      )
      expect(container.textContent).toBe('')
      unmount()
    }
  })

  it('says what was lost, with Continue', () => {
    const onSay = vi.fn()
    render(
      <GoesOn
        chat={chat({ lost: { count: 2, names: ['pnpm test', 'Read the parser'] } })}
        items={[turn()]}
        onSay={onSay}
      />,
    )
    screen.getByText('2 tasks stopped before they finished')
    screen.getByText('pnpm test and Read the parser')
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }))
    expect(onSay).toHaveBeenCalledWith(CONTINUE)
  })

  it('leaves Continue to the card of a turn that was cut off too', () => {
    const { container } = render(
      <GoesOn
        chat={chat({ lost: { count: 1, names: ['pnpm test'] } })}
        items={[turn(true)]}
        onSay={() => {}}
      />,
    )
    expect(container.textContent).toBe('')
  })
})

describe('the words', () => {
  it('count one and many', () => {
    expect(goesOnWords({ agents: 1, commands: 0 })).toBe('1 subagent working')
    expect(goesOnWords({ agents: 0, commands: 3 })).toBe('3 commands running')
    // A workflow is one of the agents, and says so.
    expect(goesOnWords({ agents: 1, workflows: 1, commands: 0 })).toBe('1 workflow running')
    expect(goesOnWords({ agents: 3, workflows: 1, commands: 1 })).toBe(
      '2 subagents, 1 workflow and 1 command running',
    )
    expect(finishedWords(undefined)).toBe('Finished')
    expect(finishedWords({ commands: 2 })).toBe('Finished, 2 commands still running')
    expect(finishedWords(undefined, 'The login works.')).toBe('The login works.')
    expect(finishedWords({ commands: 1 }, 'The login works.')).toBe(
      'The login works.\n1 command still running',
    )
    expect(lostWords(1)).toBe('1 task stopped before it finished')
    expect(lostNames({ count: 1, names: ['pnpm test'] })).toBe('pnpm test')
    expect(lostNames({ count: 7, names: ['a', 'b'] })).toBe('a, b and 5 more')
  })
})
