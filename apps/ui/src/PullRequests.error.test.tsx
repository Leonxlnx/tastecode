// @vitest-environment happy-dom
// The Pull requests error card: its action sits inside the card, under the text, as the other
// error cards put theirs (QA w15-polish 12), not in a tray under it.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('./connect', async (actual) => ({
  ...(await actual<typeof import('./connect')>()),
  listPullRequests: async () => ({ state: 'failed', error: 'GitHub didn’t answer.', prs: [] }),
}))
vi.mock('./icons', async (actual) => ({
  ...(await actual<typeof import('./icons')>()),
  RunningIcon: () => null,
}))

import { PullRequests } from './PullRequests'

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

describe('Pull requests that couldn’t be read', () => {
  it('has Try again inside the card, with the text', async () => {
    await act(async () =>
      root.render(<PullRequests active onChat={() => {}} onSettings={() => {}} />),
    )
    await act(async () => {})
    const card = host.querySelector('.yl-prs__askcard')!
    expect(card.textContent).toContain('couldn’t be read')
    const again = [...card.querySelectorAll('button')].find((b) => b.textContent === 'Try again')
    expect(again).toBeTruthy()
    expect(host.querySelector('.yl-prs__asktray')).toBeNull()
  })
})
