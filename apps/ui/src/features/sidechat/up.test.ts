// @vitest-environment happy-dom
import { beforeEach, expect, it } from 'vitest'
import { dropSideUp, keepSideUp, sideUp, upKey } from './up'

beforeEach(() => localStorage.clear())

it('keeps a pasted log up to a length that leaves room for what else is kept', () => {
  const key = upKey('c1', 't1 chat')
  const pane = {}
  keepSideUp(key, pane, null, 'x'.repeat(2_000_000))
  expect(localStorage.getItem('yolren.sidechat.up')!.length).toBeLessThan(501_000)
  dropSideUp(key, pane)
  expect(localStorage.getItem('yolren.sidechat.up')).toBeNull()
})

it('is known by the chat and the panel’s tab, whatever the window’s tab is called now', () => {
  expect(upKey('c1', 't7 chat:2')).toBe(upKey('c1', 't1 chat:2'))
  expect(upKey('c1', 't1 chat:2')).not.toBe(upKey('c1', 't1 chat'))
  const pane = {}
  keepSideUp(upKey('c1', 't1 chat'), pane, 's1', 'and why')
  // It is up in that pane: another one starts with nothing.
  expect(sideUp(upKey('c1', 't2 chat'))).toBeUndefined()
  dropSideUp(upKey('c1', 't1 chat'), pane)
})
