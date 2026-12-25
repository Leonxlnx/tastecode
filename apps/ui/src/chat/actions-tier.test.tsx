// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import type { Agent, ChatInfo, ChatItem, ChatSummary } from '@yolren/contracts'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const agentsState = vi.hoisted(() => ({ current: [] as Agent[] }))
const sendMessage = vi.hoisted(() => vi.fn((..._args: unknown[]) => 'c1'))
const chatInfoState = vi.hoisted(() => ({ current: null as ChatInfo | null }))
const summaryState = vi.hoisted(() => ({ current: null as ChatSummary | null }))

vi.mock('../agents', () => ({
  agentsNow: () => ({ agents: agentsState.current, known: true }),
  useAgents: () => ({ agents: agentsState.current, known: true }),
  useNow: () => Date.now(),
  logoFor: () => '',
  accountOf: () => undefined,
  nameOf: () => '',
  resets: () => '',
  tightest: () => undefined,
  refreshAgents: () => {},
}))

vi.mock('./store', async (actual) => ({
  ...(await actual<typeof import('./store')>()),
  sendMessage,
  useCurrentChat: () => 'c1',
  useChatInfo: () => chatInfoState.current,
  useSummary: () => summaryState.current,
}))

const git = vi.hoisted(() => ({ read: null as { repo: boolean; failed?: boolean } | null }))
vi.mock('../features/git/where', async (actual) => ({
  ...(await actual<typeof import('../features/git/where')>()),
  useRepo: () => git.read,
}))

vi.mock('../Tip', () => ({ Tip: () => null }))

const { withTier } = await import('./setupTier')
await import('./tierResolver')
const { tryAgain } = await import('./again')
const { ReviewBar } = await import('../features/review/Review')
const { addComment, clearReview } = await import('../features/review/comments')
const { InfoPane } = await import('../panel/Info')
const { setFast } = await import('../features/agentset/fast')
const { setMode } = await import('../features/agentset/modes')

const AGENTS: Agent[] = [
  {
    id: 'claude-code',
    name: 'Claude Code',
    active: 'default',
    accounts: [{ id: 'default', signedIn: true }],
    models: [
      {
        id: 'opus',
        name: 'Opus',
        efforts: ['high'],
        default: true,
        tiers: [{ id: 'ultracode', name: 'Ultracode' }],
      },
      {
        id: 'sonnet',
        name: 'Sonnet',
        efforts: ['high'],
      },
    ],
  } as unknown as Agent,
  {
    id: 'codex',
    name: 'Codex',
    active: 'default',
    accounts: [{ id: 'default', signedIn: true }],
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

beforeEach(() => {
  agentsState.current = AGENTS
  sendMessage.mockClear()
  setFast(false)
  setMode('ultracode', false)
  clearReview('c1')
})

afterEach(() => {
  document.body.replaceChildren()
  clearReview('c1')
  setFast(false)
  setMode('ultracode', false)
})

describe('follow-up senders keep Ultracode and Fast active (S065)', () => {
  it('resolves active tier from setup agent + model (including default model) and preserves explicit tiers', () => {
    setMode('ultracode', true)
    setFast(true)

    expect(
      withTier({ agent: 'claude-code', model: 'opus', effort: 'high', mode: 'auto' }),
    ).toMatchObject({ tier: 'ultracode' })

    // Default model when setup.model is empty still resolves the active tier.
    expect(
      withTier({ agent: 'claude-code', model: '', effort: 'high', mode: 'auto' }),
    ).toMatchObject({ tier: 'ultracode' })

    // Model without that tier is left without a tier.
    expect(
      withTier({ agent: 'claude-code', model: 'sonnet', effort: 'high', mode: 'auto' }).tier,
    ).toBeUndefined()

    // Codex Fast tier.
    expect(
      withTier({ agent: 'codex', model: 'gpt-5', effort: 'high', mode: 'auto' }),
    ).toMatchObject({ tier: 'priority' })

    // Explicit tier is preserved as-is.
    expect(
      withTier({
        agent: 'claude-code',
        model: 'opus',
        effort: 'high',
        mode: 'auto',
        tier: 'custom',
      }),
    ).toMatchObject({ tier: 'custom' })
  })

  it('leaves the tier the chat ran on last once its switch is off', () => {
    const last = { agent: 'codex', model: 'gpt-5', effort: 'high', mode: 'auto' } as const
    setFast(true)
    expect(withTier({ ...last, tier: 'priority' })).toEqual({ ...last, tier: 'priority' })
    setFast(false)
    expect(withTier({ ...last, tier: 'priority' })).toEqual(last)
  })

  it('sends Ultracode on Send review (ReviewBar)', async () => {
    setMode('ultracode', true)
    chatInfoState.current = {
      setup: { agent: 'claude-code', model: 'opus', effort: 'high', mode: 'auto' },
    } as unknown as ChatInfo
    addComment('c1', 'src/app.ts', [{ kind: 'add', n: 10, text: '+const x = 1' }], 'Rename x')

    const box = document.createElement('div')
    document.body.append(box)
    const root = createRoot(box)
    await act(async () => root.render(<ReviewBar onShow={() => {}} />))
    const sendBtn = [...box.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('Send'),
    )!
    await act(async () => sendBtn.click())

    expect(sendMessage).toHaveBeenCalledTimes(1)
    expect(sendMessage.mock.calls[0]![2]).toMatchObject({
      agent: 'claude-code',
      model: 'opus',
      tier: 'ultracode',
    })
    await act(async () => root.unmount())
  })

  it('sends Fast on Try again (again.ts)', async () => {
    setFast(true)
    const items: ChatItem[] = [
      { id: 'u1', kind: 'user', at: 1, parts: [{ text: 'Run tests' }] },
      { id: 'a1', kind: 'text', text: 'Starting…' },
      { id: 't1', kind: 'turn', state: 'failed', ms: 10, files: [] },
    ]
    const info = {
      setup: { agent: 'codex', model: 'gpt-5', effort: 'high', mode: 'auto' },
    } as unknown as ChatInfo

    await tryAgain('c1', items, 't1', info)
    expect(sendMessage).toHaveBeenCalledTimes(1)
    expect(sendMessage.mock.calls[0]![2]).toMatchObject({
      agent: 'codex',
      model: 'gpt-5',
      tier: 'priority',
    })
  })

  it('sends Ultracode on Commit in InfoPane', async () => {
    setMode('ultracode', true)
    summaryState.current = {
      id: 'c1',
      title: 'Fix',
      cwd: 'E:/repo',
      agent: 'claude-code',
      created: 1,
      updated: 2,
      state: 'idle',
      unread: false,
    }
    chatInfoState.current = {
      setup: { agent: 'claude-code', model: 'opus', effort: 'high', mode: 'auto' },
      files: [{ path: 'a.ts', added: 1, removed: 0 }],
      tokens: { in: 0, cached: 0, out: 0 },
      tasks: [],
    } as unknown as ChatInfo

    const box = document.createElement('div')
    document.body.append(box)
    const root = createRoot(box)
    await act(async () => root.render(<InfoPane active close={() => {}} open={() => {}} />))
    const commitBtn = [...box.querySelectorAll('button')].find((b) => b.textContent === 'Commit')!
    await act(async () => commitBtn.click())

    expect(sendMessage).toHaveBeenCalledTimes(1)
    expect(sendMessage.mock.calls[0]![2]).toMatchObject({
      agent: 'claude-code',
      model: 'opus',
      tier: 'ultracode',
    })
    await act(async () => root.unmount())
  })

  it('offers no Commit and no Create PR in InfoPane for a folder git does not know', async () => {
    summaryState.current = {
      id: 'c1',
      title: 'Fix',
      cwd: 'E:/plain',
      agent: 'claude-code',
      created: 1,
      updated: 2,
      state: 'idle',
      unread: false,
    }
    chatInfoState.current = {
      setup: { agent: 'claude-code', model: 'opus', effort: 'high', mode: 'auto' },
      files: [{ path: 'a.ts', added: 1, removed: 0 }],
      tokens: { in: 0, cached: 0, out: 0 },
      tasks: [],
    } as unknown as ChatInfo
    const shown = async (read: typeof git.read) => {
      git.read = read
      const box = document.createElement('div')
      document.body.append(box)
      const root = createRoot(box)
      await act(async () => root.render(<InfoPane active close={() => {}} open={() => {}} />))
      const names = [...box.querySelectorAll('.yl-info__actions button')].map((b) => b.textContent)
      await act(async () => root.unmount())
      git.read = null
      return names
    }
    expect(await shown({ repo: false })).toEqual(['Review changes'])
    expect(await shown({ repo: true })).toEqual(['Review changes', 'Commit', 'Create PR'])
    // Git could not be asked: nothing is taken away on a guess.
    expect(await shown({ repo: false, failed: true })).toContain('Commit')
  })
})
