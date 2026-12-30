// @vitest-environment happy-dom
import type { Agent, AgentAccount, SignInTerminal } from '@yolren/contracts'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cursorLine, isQuestion } from './asking'

vi.mock('../running', () => ({ drawRunning: () => () => {} }))
vi.mock('./SignInScreen', () => ({ default: () => <div data-screen="" /> }))

const { SigningIn } = await import('./SigningIn')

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

const isAsking = (output: string) => isQuestion(cursorLine(output))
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

  it('keeps the question in sight while its answer is typed, until it was sent', async () => {
    const asked = `Open ${url}\r\nPaste the code here: `
    await show({ url, output: asked })
    expect(await show({ url, output: `${asked}WXYZ` })).toMatchObject({ open: 'true' })
    // One longer than its terminal is wide goes on in the next line of it.
    const long = `\u001b[8;12;40t\u001b[H${asked}${'WXYZ'.repeat(20)}`
    expect(await show({ url, output: long })).toMatchObject({ open: 'true' })
    expect(await show({ url, output: `${asked}WXYZ-9\r\n` })).toEqual({
      label: 'Finish signing in in your browser',
      about: 'This page goes on by itself once you are done.',
      open: 'false',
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

  // Recorded from a Windows console: its first words, and the same screen after it was resized,
  // as it is once the terminal was opened behind Details. Its first line takes two there.
  it('knows it still once the terminal has painted its screen anew', () => {
    const first =
      '\u001b[?25l\u001b[2J\u001b[m\u001b[1m\u001b[HA line that is longer than the terminal is wide\u001b[22m\u001b[3;1H\u001b]0;cmd.exe\u0007' +
      '\u001b[?25h\u001b[?25lOpen this page:\r\n  https://sign.example/in\u001b[6;1HYour code: ABCD-1234' +
      '\u001b[8;1HPaste the code from the page: \u001b[?25h'
    const again =
      '\u001b[?25l\u001b[8;12;40t\u001b[1m\u001b[HA line that is longer than the terminal is wide\u001b[22m\u001b[K\r\n\u001b[K\r\nOpen this page:\u001b[K' +
      '\r\n  https://sign.example/in\u001b[K\r\n\u001b[K\r\nYour code: ABCD-1234\u001b[K\r\n\u001b[K\r\n' +
      'Paste the code from the page:\u001b[K\r\n\u001b[K\r\n\u001b[K\u001b[9;31H\u001b[?25h'
    expect(isAsking(first)).toBe(true)
    expect(isAsking(first + again)).toBe(true)
    // Answered: the cursor has gone on to the next line.
    expect(isAsking(`${first + again}WXYZ-9\r\n`)).toBe(false)
  })
})
