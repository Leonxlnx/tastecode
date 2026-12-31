// @vitest-environment happy-dom
import type { ChatHelper, ChatItem } from '@yolren/contracts'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const at = vi.hoisted(() => ({
  /** The conversations of helpers, by their ids in the window. */
  talks: {} as Record<string, ChatItem[]>,
}))
vi.mock('../chat/store', async (original) => ({
  ...(await original<typeof import('../chat/store')>()),
  useCurrentChat: () => 'c1',
  useChat: (id: string | null) => ({ items: at.talks[id ?? ''] ?? [], info: null, loaded: true }),
}))
vi.mock('../chat/items', async () => ({
  Notice: () => null,
  Question: () => null,
  StepMarks: (await import('react')).createContext(false),
  Steps: ({ chat, items }: { chat: string; items: ChatItem[] }) => (
    <div data-steps={chat}>{items.map((item) => item.id).join()}</div>
  ),
}))
// Hints open as popovers, which the test page doesn't draw.
vi.mock('../Tip', () => ({ Tip: () => null }))
vi.mock('../features/subagents/store', async () => {
  const { talkId } = await import('../features/subagents/talk')
  return {
    stopHelpers: () => {},
    useHelperTalk: (chat: string, item: string, _open: boolean, _kept: string, asking?: string) =>
      talkId(chat, item, asking),
  }
})

const { HelperView } = await import('./Helper')

it('answers in a helper’s conversation what a helper of its own asks', async () => {
  const helper: ChatHelper = {
    item: 'h1',
    name: 'Outer',
    state: 'running',
    at: 1,
    needs: 'approval',
    transcript: 'live',
  }
  let shown: ChatHelper = { ...helper, asking: 'child-9' }
  at.talks = {
    'helper:c1:h1:child-9': [
      { id: 'read', kind: 'tool', tool: 'read', title: 'Read', state: 'done' },
      { id: 'ask:x', kind: 'tool', tool: 'run', title: 'Run', state: 'asking' },
    ] as ChatItem[],
  }
  const page = document.body.appendChild(document.createElement('div'))
  const root = createRoot(page)
  const draw = () =>
    act(async () => root.render(<HelperView chat="c1" helper={shown} active onBack={() => {}} />))
  await draw()
  const steps = () =>
    [...page.querySelectorAll<HTMLElement>('[data-steps]')].map((one) => [
      one.dataset['steps'],
      one.textContent,
    ])
  // Only what is asked, through the conversation it is asked in.
  expect(steps()).toEqual([['helper:c1:h1:child-9', 'ask:x']])
  shown = helper
  await draw()
  expect(steps()).toEqual([])
  await act(async () => root.unmount())
})

it('says once what it runs on, and what it does until it has a result', async () => {
  const page = document.body.appendChild(document.createElement('div'))
  const root = createRoot(page)
  const show = async (more: Partial<ChatHelper>) => {
    const helper: ChatHelper = {
      item: 'h2',
      task: 'Check the menu',
      state: 'running',
      at: 1,
      model: 'opus',
      modelName: 'Opus 5.6',
      on: 'Claude Code · Opus 5.6 · work@example.com',
      ...more,
    }
    await act(async () =>
      root.render(<HelperView chat="c1" helper={helper} active onBack={() => {}} />),
    )
    return page.textContent!
  }
  const working = await show({ report: 'Reading rows.ts' })
  expect(working.match(/Opus 5\.6/g)).toHaveLength(1)
  expect(working).toContain('Claude Code · work@example.com')
  expect(working).toContain('NowReading rows.ts')
  expect(working).not.toContain('Result')
  expect(await show({ state: 'done', report: 'All fine.' })).toContain('ResultAll fine.')
  await act(async () => root.unmount())
})
