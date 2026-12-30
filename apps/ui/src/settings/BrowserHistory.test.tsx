// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { reloadVisits } from '../features/browser/history'

const { BrowserHistory } = await import('./BrowserHistory')

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const at = (day: number, hour: number) => new Date(2026, 11, day, hour).getTime()
let root: Root
let host: HTMLElement
beforeEach(() => {
  vi.useFakeTimers({ now: at(30, 14) })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  localStorage.clear()
  vi.useRealTimers()
})

it('has each day once, newest first, also after the clock was set back', async () => {
  // In the order they were opened, the last first: the clock was ahead for one of them.
  const visits = [
    ['now', at(30, 13)],
    ['yesterday', at(29, 9)],
    ['with a wrong clock', at(31, 20)],
    ['this morning', at(30, 8)],
    ['long ago', at(22, 8)],
  ].map(([title, at]) => ({ url: `https://a.example/${title}`, title, at }))
  localStorage.setItem('yolren.browser.history', JSON.stringify(visits))
  reloadVisits()
  await act(async () => root.render(<BrowserHistory onLeave={() => {}} />))
  const days = [...host.querySelectorAll('[role="group"]')].map((day) => [
    day.getAttribute('aria-label'),
    ...[...day.querySelectorAll('.yl-set__name')].map((one) => one.textContent),
  ])
  expect(days).toEqual([
    ['Thu, Dec 31', 'with a wrong clock'],
    ['Today', 'now', 'this morning'],
    ['Yesterday', 'yesterday'],
    ['Tue, Dec 22', 'long ago'],
  ])
})
