// @vitest-environment happy-dom
// A turn that failed while its agent's account is signed out: the agent's own hint (/login)
// has no place here, so the row offers the way to Settings › Accounts (QA w15-qa2 F2).
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const agents = vi.hoisted(() => ({ signedOut: false }))
vi.mock('../agents', async (actual) => ({
  ...(await actual<typeof import('../agents')>()),
  useAccountOut: () => false,
  useAccountSignedOut: (_agent: unknown, _account: unknown, ask: boolean) =>
    ask && agents.signedOut,
}))
const askSettings = vi.hoisted(() => vi.fn())
vi.mock('../settingsAsk', () => ({ askSettings }))
vi.mock('../icons', async (actual) => ({
  ...(await actual<typeof import('../icons')>()),
  RunningIcon: () => null,
}))

import { Turn } from './items'

type TurnItem = Parameters<typeof Turn>[0]['item']
const FAILED = {
  id: 'turn-1',
  type: 'turn',
  state: 'failed',
  ms: 1200,
  files: [],
  error: 'Claude Code is signed out. Sign in again in Settings › Accounts.',
} as unknown as TurnItem

let host: HTMLDivElement
let root: Root

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  agents.signedOut = false
  askSettings.mockReset()
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

function render(item: TurnItem, last = true) {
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
        said=""
        onFork={null}
        onChanges={() => {}}
        onSay={() => {}}
      />,
    ),
  )
}
const button = (text: string) =>
  [...host.querySelectorAll('button')].find((one) => one.textContent?.trim() === text)

describe('a failed turn of a signed-out agent', () => {
  it('offers Accounts, which opens Settings › Accounts, beside Try again', () => {
    agents.signedOut = true
    render(FAILED)
    expect(host.textContent).toContain('Claude Code is signed out.')
    expect(button('Try again')).toBeTruthy()
    act(() => button('Accounts')!.click())
    expect(askSettings).toHaveBeenCalledWith('accounts')
  })

  it('offers no Accounts while the account is signed in', () => {
    render(FAILED)
    expect(button('Accounts')).toBeUndefined()
    expect(button('Try again')).toBeTruthy()
  })

  it('offers nothing on a turn that is not the last one', () => {
    agents.signedOut = true
    render(FAILED, false)
    expect(button('Accounts')).toBeUndefined()
  })
})
