// @vitest-environment happy-dom
import type { ChatHelper, ChatItem } from '@yolren/contracts'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const at = vi.hoisted(() => ({
  helpers: [] as ChatHelper[],
  /** The conversations of helpers, by their ids in the window. */
  talks: {} as Record<string, ChatItem[]>,
}))
vi.mock('../chat/store', async (original) => ({
  ...(await original<typeof import('../chat/store')>()),
  useCurrentChat: () => 'c1',
  useChat: (id: string | null) => ({ items: at.talks[id ?? ''] ?? [], info: null, loaded: true }),
}))
vi.mock('../chat/items', () => ({
  Notice: () => null,
  Question: () => null,
  Steps: ({ chat, items }: { chat: string; items: ChatItem[] }) => (
    <div data-steps={chat}>{items.map((item) => item.id).join()}</div>
  ),
}))
// Hints open as popovers, which the test page doesn't draw.
vi.mock('../Tip', () => ({ Tip: () => null }))
vi.mock('../features/subagents/store', async () => {
  const { talkId } = await import('../features/subagents/talk')
  return {
    useHelpers: () => at.helpers,
    stopHelpers: () => {},
    useHelperTalk: (chat: string, item: string, _open: boolean, _kept: string, asking?: string) =>
      talkId(chat, item, asking),
  }
})

const { HelpersPane } = await import('./Agents')

it('answers in a helper’s conversation what a helper of its own asks', async () => {
  const helper: ChatHelper = {
    item: 'h1',
    name: 'Outer',
    state: 'running',
    at: 1,
    needs: 'approval',
    transcript: 'live',
  }
  at.helpers = [{ ...helper, asking: 'child-9' }]
  at.talks = {
    'helper:c1:h1:child-9': [
      { id: 'read', kind: 'tool', tool: 'read', title: 'Read', state: 'done' },
      { id: 'ask:x', kind: 'tool', tool: 'run', title: 'Run', state: 'asking' },
    ] as ChatItem[],
  }
  const page = document.body.appendChild(document.createElement('div'))
  const root = createRoot(page)
  const draw = () => act(async () => root.render(<HelpersPane active />))
  await draw()
  await act(async () => page.querySelector<HTMLElement>('.f-subagents-row')!.click())
  const steps = () =>
    [...page.querySelectorAll<HTMLElement>('[data-steps]')].map((one) => [
      one.dataset['steps'],
      one.textContent,
    ])
  // Only what is asked, through the conversation it is asked in.
  expect(steps()).toEqual([['helper:c1:h1:child-9', 'ask:x']])
  at.helpers = [helper]
  await draw()
  expect(steps()).toEqual([])
  await act(async () => root.unmount())
})
