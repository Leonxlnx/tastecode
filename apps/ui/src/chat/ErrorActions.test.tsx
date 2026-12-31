// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import {
  CREATIFY_MESSAGE_PREFIX,
  CREATIFY_PATH,
  type ChatInfo,
  type ChatItem,
  type ChatSummary,
} from '@yolren/contracts'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Agent } from '@yolren/contracts'

const agentList = vi.hoisted(() => ({ current: [] as Agent[] }))
vi.mock('../agents', () => ({
  useAgents: () => ({ agents: agentList.current, known: true }),
  agentsNow: () => ({ agents: agentList.current, known: true }),
  logoFor: () => '',
  accountOf: (agent: Agent, id: string) => agent.accounts.find((one) => one.id === id),
  nameOf: (_agent: unknown, account: { label?: string; id: string }) => account.label ?? account.id,
  shortNameOf: (_agent: unknown, account: { label?: string; id: string }) =>
    account.label ?? account.id,
}))
vi.mock('../host', () => ({
  host: { available: false, engine: false, send: () => {}, on: () => () => {} },
  request: vi.fn(),
}))
const sendMessage = vi.hoisted(() => vi.fn(() => 'new-chat'))
const setChatSetup = vi.hoisted(() => vi.fn())
const there = vi.hoisted(() => ({
  efforts: [] as string[],
  effort: undefined as string | undefined,
}))
vi.mock('./store', async (actual) => ({
  ...(await actual<typeof import('./store')>()),
  sendMessage,
  setChatSetup,
}))
vi.mock('../models', async (actual) => ({
  ...(await actual<typeof import('../models')>()),
  usable: () => [
    {
      id: 'claude-code',
      name: 'Claude Code',
      logo: '',
      models: [{ id: 'm1', model: 'm1', name: 'Model', ...there, default: true }],
    },
  ],
}))
// Its menu, as plain buttons.
vi.mock('../ChoiceMenu', () => ({
  ChoiceMenu: (props: { choices: { id: string }[]; onPick: (id: string) => void }) => (
    <>
      {props.choices.map((one) => (
        <button key={one.id} data-pick={one.id} onClick={() => props.onPick(one.id)} />
      ))}
    </>
  ),
}))

const { ContinueRow, failedAsk } = await import('./ErrorActions')
const { CONTINUE } = await import('./resume')
const { setFast } = await import('../features/agentset/fast')
const { setMode } = await import('../features/agentset/modes')

let root: Root | undefined
const onSay = vi.fn()
beforeEach(() => {
  sendMessage.mockClear()
  setChatSetup.mockClear()
  onSay.mockClear()
  agentList.current = []
  Object.assign(there, { efforts: [], effort: undefined })
  setFast(false)
  setMode('ultracode', false)
})
afterEach(() => {
  act(() => root?.unmount())
  document.body.replaceChildren()
  setFast(false)
  setMode('ultracode', false)
})

describe('carrying a failed chat on in another agent', () => {
  // Only its words went along: what was attached stayed behind, and Creatify was off.
  it('sends your last message there as it was', async () => {
    const box = document.createElement('div')
    document.body.append(box)
    root = createRoot(box)
    const items: ChatItem[] = [
      {
        id: `${CREATIFY_MESSAGE_PREFIX}1`,
        kind: 'user',
        at: 1,
        parts: [{ text: 'A poster' }, { file: 'notes.txt', pasted: 'blue' }],
      },
      { id: 't1', kind: 'turn', state: 'failed', ms: 10, files: [] },
    ]
    const chat = { id: 'c1', agent: 'codex', state: 'failed', cwd: 'E:/work' }
    const info = { setup: { agent: 'codex', mode: 'ask' } }
    const onOpen = vi.fn()
    await act(async () =>
      root!.render(
        <ContinueRow
          chat={chat as unknown as ChatSummary}
          info={info as unknown as ChatInfo}
          items={items}
          onSay={onSay}
          onOpen={onOpen}
        />,
      ),
    )
    await act(async () => {
      box.querySelector<HTMLButtonElement>('[data-pick="claude-code"]')!.click()
      await new Promise((done) => setTimeout(done, 0))
    })
    const sent = sendMessage.mock.lastCall as unknown as unknown[]
    expect(sent[1]).toEqual([
      { text: 'A poster' },
      { file: { name: 'notes.txt', text: 'blue' } },
      { file: { name: 'Creatify', path: CREATIFY_PATH } },
    ])
    expect(sent[2]).toMatchObject({ agent: 'claude-code', model: 'm1' })
    expect(onOpen).toHaveBeenCalledWith('new-chat')
  })

  it('carries its effort along, not the least the other agent starts on', async () => {
    const box = document.createElement('div')
    document.body.append(box)
    root = createRoot(box)
    const model = { id: 'gpt-5', name: 'GPT-5', efforts: ['low', 'high', 'max'], default: true }
    const account = { id: 'default', name: 'Personal', email: 'user@example.com' }
    agentList.current = [
      {
        id: 'codex',
        name: 'Codex',
        active: 'default',
        installed: true,
        accounts: [{ ...account, signedIn: true, standing: 'ready', limits: [] }],
        models: [model],
      } as unknown as Agent,
    ]
    Object.assign(there, { efforts: ['low', 'medium', 'high', 'ultra'], effort: 'low' })
    const items: ChatItem[] = [
      { id: 'u1', kind: 'user', at: 1, parts: [{ text: 'Finish feature' }] },
      { id: 't1', kind: 'turn', state: 'failed', ms: 10, files: [] },
    ]
    const chat = { id: 'c-max', agent: 'codex', state: 'failed', cwd: 'E:/repo' }
    const starts = async (effort: string) => {
      const info = { setup: { agent: 'codex', model: 'gpt-5', effort, mode: 'ask' } }
      await act(async () =>
        root!.render(
          <ContinueRow
            chat={chat as unknown as ChatSummary}
            info={info as unknown as ChatInfo}
            items={items}
            onSay={onSay}
            onOpen={vi.fn()}
          />,
        ),
      )
      await act(async () => {
        box.querySelector<HTMLButtonElement>('[data-pick="claude-code"]')!.click()
        await new Promise((done) => setTimeout(done, 0))
      })
      return (sendMessage.mock.lastCall as unknown as { effort: string }[])[2]!.effort
    }
    expect(await starts('max')).toBe('ultra')
    expect(await starts('high')).toBe('high')
    // None said: what the other agent starts on by itself.
    expect(await starts('')).toBe('low')
  })

  it('keeps a worktree chat isolated on its branch, and moves it to another account itself (S031)', async () => {
    const box = document.createElement('div')
    document.body.append(box)
    root = createRoot(box)
    agentList.current = [
      {
        id: 'codex',
        name: 'Codex',
        active: 'default',
        accounts: [
          {
            id: 'default',
            label: 'Personal',
            signedIn: true,
            standing: 'held',
            limits: [],
          },
          {
            id: 'work',
            label: 'Work',
            signedIn: true,
            standing: 'ready',
            limits: [],
          },
        ],
        models: [
          {
            id: 'gpt-5',
            name: 'GPT-5',
            efforts: ['high'],
            default: true,
            tiers: [{ id: 'priority', name: 'Fast' }],
          },
        ],
      } as unknown as Agent,
    ]
    setFast(true)

    const items: ChatItem[] = [
      { id: 'u1', kind: 'user', at: 1, parts: [{ text: 'Finish feature' }] },
      { id: 't1', kind: 'turn', state: 'failed', ms: 10, files: [] },
    ]
    const chat = {
      id: 'c-wt',
      agent: 'codex',
      state: 'failed',
      cwd: 'E:/repo',
      branch: 'tastecode/wt-1',
      checkout: 'E:/trees/wt-1',
    }
    const info = {
      account: 'default',
      setup: { agent: 'codex', model: 'gpt-5', effort: 'high', mode: 'auto' },
    }
    const onOpen = vi.fn()
    await act(async () =>
      root!.render(
        <ContinueRow
          chat={chat as unknown as ChatSummary}
          info={info as unknown as ChatInfo}
          items={items}
          onSay={onSay}
          onOpen={onOpen}
        />,
      ),
    )

    // Continue in another agent
    await act(async () => {
      box.querySelector<HTMLButtonElement>('[data-pick="claude-code"]')!.click()
      await new Promise((done) => setTimeout(done, 0))
    })
    const sent = sendMessage.mock.lastCall as unknown as unknown[]
    expect(sent[3]).toBe('E:/repo')
    expect(sent[6]).toEqual({ isolate: true, base: 'tastecode/wt-1' })
    expect(sent[8]).toBe('c-wt')

    // It is one account that is full, not the agent.
    expect(box.querySelector('.yl-now__doing')?.textContent).toBe('Personal is at its limit')

    // Another account of the same agent: this chat itself goes on there.
    const before = sendMessage.mock.calls.length
    await act(async () => {
      // One press on its name, no menu in between.
      ;[...box.querySelectorAll<HTMLButtonElement>('.yl-now button')]
        .find((one) => one.textContent?.startsWith('Continue in '))!
        .click()
      await new Promise((done) => setTimeout(done, 0))
    })
    expect(sendMessage).toHaveBeenCalledTimes(before)
    expect(setChatSetup).toHaveBeenCalledExactlyOnceWith('c-wt', { account: 'work' })
    expect(onSay).toHaveBeenCalledExactlyOnceWith(CONTINUE)
  })

  it('keeps a projectless chat in its work folder instead of creating a new empty one (S031)', async () => {
    const box = document.createElement('div')
    document.body.append(box)
    root = createRoot(box)
    const items: ChatItem[] = [
      { id: 'u1', kind: 'user', at: 1, parts: [{ text: 'Check my draft' }] },
      { id: 't1', kind: 'turn', state: 'failed', ms: 10, files: [] },
    ]
    const chat = {
      id: 'c-alone',
      agent: 'codex',
      state: 'failed',
      cwd: '',
      work: 'E:/chats/c-alone',
    }
    const info = { setup: { agent: 'codex', mode: 'ask' } }
    await act(async () =>
      root!.render(
        <ContinueRow
          chat={chat as unknown as ChatSummary}
          info={info as unknown as ChatInfo}
          items={items}
          onSay={onSay}
          onOpen={vi.fn()}
        />,
      ),
    )
    await act(async () => {
      box.querySelector<HTMLButtonElement>('[data-pick="claude-code"]')!.click()
      await new Promise((done) => setTimeout(done, 0))
    })
    const sent = sendMessage.mock.lastCall as unknown as unknown[]
    expect(sent[3]).toBe('E:/chats/c-alone')
    expect(sent[6]).toBeUndefined()
  })

  it('sends the failed prompt instead of a live queued follow-up (S032)', async () => {
    const box = document.createElement('div')
    document.body.append(box)
    root = createRoot(box)
    const items: ChatItem[] = [
      { id: 'u1', kind: 'user', at: 1, parts: [{ text: 'Fix the login bug' }] },
      { id: 'q1', kind: 'user', at: 2, queued: true, parts: [{ text: 'Then update the docs' }] },
      { id: 't1', kind: 'turn', state: 'failed', ms: 10, files: [] },
    ]
    const chat = { id: 'c1', agent: 'codex', state: 'failed', cwd: 'E:/work' }
    const info = { setup: { agent: 'codex', mode: 'ask' } }
    await act(async () =>
      root!.render(
        <ContinueRow
          chat={chat as unknown as ChatSummary}
          info={info as unknown as ChatInfo}
          items={items}
          onSay={onSay}
          onOpen={vi.fn()}
        />,
      ),
    )
    expect(box.querySelector('.f-agentset-cont')?.getAttribute('data-open')).toBe('true')
    await act(async () => {
      box.querySelector<HTMLButtonElement>('[data-pick="claude-code"]')!.click()
      await new Promise((done) => setTimeout(done, 0))
    })
    const sent = sendMessage.mock.lastCall as unknown as unknown[]
    expect(sent[1]).toEqual([{ text: 'Fix the login bug' }])
  })

  it('still offers and sends the failed prompt after reload with a held queue (S032)', async () => {
    const box = document.createElement('div')
    document.body.append(box)
    root = createRoot(box)
    // After reload: queued item appears after the failed turn, and summary.state is 'idle'.
    const items: ChatItem[] = [
      { id: 'u1', kind: 'user', at: 1, parts: [{ text: 'Fix the login bug' }] },
      { id: 't1', kind: 'turn', state: 'failed', ms: 10, files: [] },
      { id: 'q1', kind: 'user', at: 2, queued: true, parts: [{ text: 'Then update the docs' }] },
    ]
    const chat = { id: 'c1', agent: 'codex', state: 'idle', cwd: 'E:/work' }
    const info = { setup: { agent: 'codex', mode: 'ask' } }
    await act(async () =>
      root!.render(
        <ContinueRow
          chat={chat as unknown as ChatSummary}
          info={info as unknown as ChatInfo}
          items={items}
          onSay={onSay}
          onOpen={vi.fn()}
        />,
      ),
    )
    expect(box.querySelector('.f-agentset-cont')?.getAttribute('data-open')).toBe('true')
    await act(async () => {
      box.querySelector<HTMLButtonElement>('[data-pick="claude-code"]')!.click()
      await new Promise((done) => setTimeout(done, 0))
    })
    const sent = sendMessage.mock.lastCall as unknown as unknown[]
    expect(sent[1]).toEqual([{ text: 'Fix the login bug' }])
  })

  it('hides the offer if a non-queued message followed the failed turn (S032)', () => {
    const items: ChatItem[] = [
      { id: 'u1', kind: 'user', at: 1, parts: [{ text: 'Fix the login bug' }] },
      { id: 't1', kind: 'turn', state: 'failed', ms: 10, files: [] },
      { id: 'u2', kind: 'user', at: 2, parts: [{ text: 'Try something else' }] },
    ]
    expect(failedAsk(items)).toBeNull()
  })
})
