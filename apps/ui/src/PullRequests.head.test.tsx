// @vitest-environment happy-dom
// A pull request's line under its title: which branch goes into which, the same words in every
// state (who merged or closed it isn't known here), and the whole of a long branch name.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const long = 'feature/a-very-long-branch-name-that-was-made-by-a-tool-and-not-by-a-person'
const pr = (number: number, state: string, branch: string) => ({
  url: `https://github.com/acme/website/pull/${number}`,
  number,
  title: 'Fix the header',
  repo: 'acme/website',
  author: 'mia',
  state,
  updated: 1,
  branch,
  base: 'main',
  added: 1,
  removed: 1,
  review: '',
  checks: 'passing',
  mine: true,
  reviewing: false,
})
const fake = vi.hoisted(() => ({ prs: [] as unknown[] }))
vi.mock('./connect', async (actual) => ({
  ...(await actual<typeof import('./connect')>()),
  listPullRequests: async () => ({ state: 'ok', prs: fake.prs, login: 'mia' }),
}))
vi.mock('./icons', async (actual) => ({
  ...(await actual<typeof import('./icons')>()),
  RunningIcon: () => null,
}))

import { PullRequests } from './PullRequests'

const proto = HTMLElement.prototype as unknown as Record<string, unknown>
proto['getAnimations'] ??= () => []
proto['animate'] ??= () => ({ finished: Promise.resolve(), cancel: () => {} })

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  HTMLElement.prototype.showPopover ??= () => {}
  localStorage.clear()
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})
const wait = () => act(async () => new Promise((done) => setTimeout(done, 30)))
const open = async (number: number) => {
  await act(async () => host.querySelector<HTMLElement>(`[data-url$="/${number}"]`)!.click())
  await wait()
  return host.querySelector('.yl-prd__by')!
}

it('says what goes where in the same words when it is open, merged or closed', async () => {
  fake.prs = [pr(12, 'open', long), pr(13, 'merged', 'fix/header'), pr(14, 'closed', 'fix/foot')]
  await act(async () =>
    root.render(<PullRequests active onChat={() => {}} onSettings={() => {}} />),
  )
  await wait()
  const words = (line: Element) =>
    [...line.querySelectorAll('.yl-prd__author, .yl-prd__quiet, .yl-prd__name')].map(
      (one) => one.textContent,
    )
  expect(words(await open(13))).toEqual(['You', 'into', 'main', 'from', 'fix/header'])
  expect(words(await open(14))).toEqual(['You', 'into', 'main', 'from', 'fix/foot'])
  const line = await open(12)
  expect(words(line)).toEqual(['You', 'into', 'main', 'from', long])
  // The chip shows only the start of a long name; its hint has all of it.
  expect(line.querySelector('button.yl-prd__branch .nd-tip')?.textContent).toBe(`Copy ${long}`)
})
