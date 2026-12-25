// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

vi.mock('../running', () => ({ drawRunning: () => () => {} }))
vi.mock('../Tip', () => ({ Tip: () => null }))
vi.mock('../chat/store', async (original) => ({
  ...(await original<typeof import('../chat/store')>()),
  useCurrentChat: () => 'chat-1',
  useSummary: () => ({
    id: 'chat-1',
    title: 'Offline drafts',
    state: 'idle',
    cwd: 'E:/work/app',
    checkout: 'E:/copies/app-1',
    updated: 0,
  }),
  useChatInfo: () => ({
    setup: { agent: 'claude-code', model: '', effort: '', mode: 'ask' },
    turns: 1,
    worked: 0,
    tokens: { in: 0, out: 0, cached: 0 },
    cost: 0,
    tasks: [],
    files: [
      { path: 'E:/copies/app-1/src/drafts.ts', added: 1200, removed: 3 },
      { path: 'E:/elsewhere/notes.md', added: 1, removed: 0 },
    ],
  }),
}))

const { InfoPane } = await import('./Info')
const { usePanelAsk, usePanelAsks } = await import('../features/links/open')

it('opens a changed file from the chat’s own folder, and not one outside it', async () => {
  let asked: unknown
  function Panel() {
    usePanelAsks(() => {})
    asked = usePanelAsk('files')
    return <InfoPane active close={() => {}} />
  }
  const host = document.createElement('div')
  const root = createRoot(host)
  await act(async () => root.render(<Panel />))
  const [drafts, notes] = host.querySelectorAll<HTMLButtonElement>('.yl-info__file')
  expect(drafts!.textContent).toContain('+1,200')
  expect(notes!.disabled).toBe(true)
  await act(async () => drafts!.click())
  expect(asked).toMatchObject({ tool: 'files', root: 'E:/copies/app-1', path: 'src/drafts.ts' })
  await act(async () => root.unmount())
})
