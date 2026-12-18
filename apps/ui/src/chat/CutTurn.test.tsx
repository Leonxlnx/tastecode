// @vitest-environment happy-dom
// A turn cut by quitting: the card with Continue is the one note; the line "Cut off after …" under it
// said the same thing again (QA w15-qa1).
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../agents', async (actual) => ({
  ...(await actual<typeof import('../agents')>()),
  useAccountOut: () => false,
  useAccountSignedOut: () => false,
}))
vi.mock('../icons', async (actual) => ({
  ...(await actual<typeof import('../icons')>()),
  RunningIcon: () => null,
}))

import { Turn } from './items'

type TurnItem = Parameters<typeof Turn>[0]['item']
const CUT = {
  id: 'turn-1',
  type: 'turn',
  state: 'stopped',
  cut: true,
  ms: 7000,
  files: [],
} as unknown as TurnItem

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

function render(last: boolean) {
  act(() =>
    root.render(
      <Turn
        chat="chat-1"
        agent="claude-code"
        account="default"
        item={CUT}
        patches={new Map()}
        last={last}
        busy={false}
        pr={undefined}
        said=""
        onFork={null}
        onChanges={() => {}}
        onSay={() => {}}
      />,
    ),
  )
}

describe('a turn cut off by quitting', () => {
  it('shows the card with Continue and no second line saying the same', () => {
    render(true)
    expect(host.textContent).toContain('closed before this turn finished')
    expect([...host.querySelectorAll('button')].some((b) => b.textContent === 'Continue')).toBe(
      true,
    )
    expect(host.textContent).not.toContain('Cut off')
  })

  it('keeps the line on an earlier turn, which has no card', () => {
    render(false)
    expect(host.textContent).toContain('Cut off after 7s')
    expect(host.querySelector('.yl-resume')).toBeNull()
  })
})
