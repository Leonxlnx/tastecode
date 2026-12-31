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

function render(last: boolean, item = CUT, said = '') {
  act(() =>
    root.render(
      <Turn
        chat="chat-1"
        agent="claude-code"
        account="default"
        item={item}
        patches={new Map()}
        last={last}
        busy={false}
        pr={undefined}
        said={said}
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
    expect(host.textContent).not.toMatch(/Cut off|Stopped early/)
  })

  it('is one that stopped early, once something else was said: why is of no use then', () => {
    render(false)
    expect(host.textContent).toContain('Stopped early after 7s')
    expect(host.textContent).not.toMatch(/closed|Cut off/)
    expect(host.querySelector('.yl-resume')).toBeNull()
  })
})

describe('a turn stopped at its limit', () => {
  const LIMITED = { ...CUT, state: 'failed', cut: undefined, limit: true } as unknown as TurnItem

  it('shows its card alone: no second box saying it stopped at the limit', () => {
    render(true, LIMITED)
    expect(host.querySelector('.yl-limitc')).not.toBeNull()
    expect(host.querySelector('.yl-turn')).toBeNull()
  })

  it('keeps Copy under the card, in a plain row and not in the box of a failed turn', () => {
    render(true, LIMITED, 'What it wrote')
    const line = host.querySelector('.yl-turn')!
    expect(line.getAttribute('data-state')).toBeNull()
    expect(line.querySelector('button')?.getAttribute('aria-label')).toContain('Copy')
    expect(host.textContent).not.toContain('Stopped at the limit')
  })

  it('keeps the line on an earlier turn, which has no card', () => {
    render(false, LIMITED)
    expect(host.querySelector('.yl-limitc')).toBeNull()
    expect(host.textContent).toContain('Stopped at the limit after 7s')
  })
})
