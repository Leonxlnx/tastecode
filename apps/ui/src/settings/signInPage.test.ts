import { expect, it } from 'vitest'
import type { Agent } from '@yolren/contracts'
import { signInPage } from './signInPage'

const agent = (more: Partial<Agent>) => ({ id: 'a', name: 'A', accounts: [], ...more }) as Agent

it('leads to the accounts where one can sign in, else to the agents', () => {
  expect(signInPage([agent({ installed: true, login: 'browser' })])).toBe('accounts')
  // Whether it is installed is still being looked at: its Sign in is there already.
  expect(signInPage([agent({ installed: null, login: 'cli' })])).toBe('accounts')
  expect(signInPage([agent({ installed: false, login: 'browser' })])).toBe('agents')
  expect(signInPage([agent({ installed: true })])).toBe('agents')
  expect(signInPage([])).toBe('agents')
})
