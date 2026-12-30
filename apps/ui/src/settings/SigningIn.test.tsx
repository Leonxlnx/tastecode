// @vitest-environment happy-dom
import type { Agent, AgentAccount, SignInTerminal } from '@yolren/contracts'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../running', () => ({ drawRunning: () => () => {} }))
vi.mock('./SignInScreen', () => ({ default: () => <div data-screen="" /> }))

const { isAsking, SigningIn } = await import('./SigningIn')

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let page: HTMLElement
beforeEach(() => {
  vi.useFakeTimers()
  page = document.createElement('div')
  document.body.append(page)
  root = createRoot(page)
})
afterEach(() => {
  act(() => root.unmount())
  page.remove()
  vi.useRealTimers()
})

const agent = { id: 'acp:any', name: 'Any agent' } as Agent
const show = async (terminal: Partial<SignInTerminal>) => {
  const account = {
    id: 'default',
    signingIn: 'browser',
    signInTerminal: { output: '', offset: 0, ...terminal },
  } as AgentAccount
  act(() => root.render(<SigningIn agent={agent} account={account} />))
  await act(() => vi.advanceTimersByTimeAsync(4100))
  return {
    label: page.querySelector('.yl-set__label')?.textContent,
    about: page.querySelector('.yl-set__about')?.textContent,
    open: page.querySelector('[aria-expanded]')?.getAttribute('aria-expanded'),
  }
}
const url = 'https://sign.example/in'

describe('a sign-in under way', () => {
  it('shows the question of a tool that opened a page and waits for its code', async () => {
    expect(await show({ url, output: `Open ${url}\r\nPaste the code here: ` })).toEqual({
      label: 'Any agent asks something',
      about: 'Sign in on its page, then answer below.',
      open: 'true',
    })
  })

  it('leaves one that only waits for its page alone', async () => {
    expect(await show({ url, output: `Open ${url}\r\nWaiting for you to sign in...` })).toEqual({
      label: 'Finish signing in in your browser',
      about: 'This page goes on by itself once you are done.',
      open: 'false',
    })
  })

  it('knows a question by the end of what is printed, on every system’s terminal', () => {
    expect(isAsking('Which account?\r\n')).toBe(false)
    expect(isAsking('Code:\u001b[0m \u001b[?25h')).toBe(true)
    // Windows' console places the next line instead of ending the one before.
    expect(isAsking('Code: \u001b[2;1HWaiting')).toBe(false)
    expect(isAsking('Waiting\u001b[2;1H\u001b[1mPaste the code >\u001b[0m')).toBe(true)
    expect(isAsking('Visit https://sign.example/in?')).toBe(false)
  })
})
