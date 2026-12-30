// @vitest-environment happy-dom
import type { Agent, ProfileStats } from '@yolren/contracts'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { WORDS } from './locale'
import { PRODUCT_NAME } from './product'

const pad = (n: number) => String(n).padStart(2, '0')
const dayKey = (date: Date) =>
  `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
const today = new Date()
const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1, 12)

const STATS: ProfileStats = {
  chats: 3,
  first: new Date(2026, 9, 2).getTime(),
  turns: 6,
  messages: 5,
  tokens: { in: 1_887, out: 194 },
  days: [
    { day: dayKey(yesterday), turns: 2 },
    { day: dayKey(today), turns: 1 },
  ],
  accounts: [{ agent: 'codex', account: 'default', chats: 1, turns: 3, tokens: 388 }],
  models: [{ agent: 'codex', model: 'gpt-5.5', chats: 2, tokens: 388 }],
}

let stats: ProfileStats | null = STATS
let failed = false
const read = vi.fn(async () => (failed ? { stats: null, failed } : { stats }))

vi.mock('./me', () => ({
  NAME_MAX: 60,
  useMe: () => ({ name: 'Ada' }),
  faceOf: () => 'logo.png',
  keptStats: () => null,
  readStats: () => read(),
  saveMe: vi.fn(),
}))

const codex: Agent = {
  id: 'codex',
  name: 'Codex',
  installed: true,
  version: '1.0.0',
  active: 'default',
  chosen: 'default',
  accounts: [{ id: 'default', builtIn: true, signedIn: true, limits: [], standing: 'ready' }],
  models: [{ id: 'gpt-5.5', name: 'GPT-5.5' }],
} as unknown as Agent

vi.mock('./agents', async (actual) => ({
  ...(await actual<typeof import('./agents')>()),
  useAgents: () => ({ known: true, agents: [codex] }),
}))
vi.mock('./ProviderLogo', () => ({ ProviderLogo: () => null }))
vi.mock('./connect', () => ({
  githubStatus: async () => ({ state: 'no-gh', accounts: [] }),
  listPullRequests: async () => ({ state: 'ok', prs: [] }),
  useGitHubAccount: () => null,
}))
vi.mock('./chat/store', () => ({ useChats: () => [] }))
vi.mock('./workspace', () => ({
  useWorkspace: () => ({ opened: [] }),
  projectFolders: () => [],
}))

const { Profile } = await import('./Profile')

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  // happy-dom has no popovers; the page's tips use them.
  HTMLElement.prototype.showPopover ??= function () {}
  HTMLElement.prototype.hidePopover ??= function () {}
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  stats = STATS
  failed = false
})

async function page() {
  await act(async () => {
    root.render(<Profile onSettings={() => {}} onPullRequests={() => {}} />)
  })
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
}

const texts = (selector: string) =>
  [...host.querySelectorAll(selector)].map((one) => one.textContent?.trim() ?? '')
const COMPACT = new Intl.NumberFormat(WORDS, { notation: 'compact', maximumFractionDigits: 1 })
const MONTH_YEAR = new Intl.DateTimeFormat(WORDS, { month: 'long', year: 'numeric' })

describe('the profile page', () => {
  it("shows the server's totals and only those", async () => {
    await page()
    expect(texts('.yl-prof__label')).toEqual(['Chats', 'Turns', 'Tokens', 'Active days'])
    expect(texts('.yl-prof__detail')).toEqual([
      '5 messages',
      `${COMPACT.format(1_887)} in · ${COMPACT.format(194)} out`,
      'in the last year',
    ])
    expect(host.textContent).not.toMatch(/Time worked|At API prices|Files changed|Coming soon/)
    expect(host.querySelector('.yl-prof__share')).toBeNull()
    expect(texts('h2')).toEqual(['Totals', 'Activity', 'Agents', 'GitHub'])
  })

  it('draws the days, the streak and the name line from the figures', async () => {
    await page()
    expect(host.querySelector('.yl-heat__cells')?.getAttribute('aria-label')).toBe(
      'Turns by day, 3 turns in the last year',
    )
    expect(host.querySelectorAll('.yl-heat__cell[data-level]:not([data-level="0"])')).toHaveLength(
      2,
    )
    expect(texts('.yl-prof__facts b')[0]).toContain('2 days')
    expect(texts('.yl-prof__since')[0]).toBe(
      `On ${PRODUCT_NAME} since ${MONTH_YEAR.format(STATS.first!)}`,
    )
    expect((host.querySelector('.yl-prof__name') as HTMLInputElement).value).toBe('Ada')
  })

  it('says a day of the calendar with one comma', async () => {
    await page()
    const days = [...host.querySelectorAll('.yl-heat__cell[aria-label]')].map((cell) =>
      cell.getAttribute('aria-label'),
    )
    expect(days.length).toBeGreaterThan(360)
    for (const day of days)
      expect(day).toMatch(/turns? on [A-Z][a-z]{2}, [A-Z][a-z]{2} \d{1,2} \d{4}$/)
  })

  // happy-dom lays nothing out: the strip scrolls, so what a marked day draws around itself is cut
  // at its edges unless the strip keeps room for it.
  it('keeps room around the calendar for the line of a marked day', () => {
    const css = readFileSync(
      path.join(path.dirname(fileURLToPath(import.meta.url)), 'styles/desktop.css'),
      'utf8',
    )
    const rule = css.match(/\n\.yl-heat__scroll \{([^}]*)\}/)?.[1] ?? ''
    const line = Math.max(
      ...[...css.matchAll(/\.yl-heat__cell[^{]*\{\s*box-shadow:([^;]*);/g)].flatMap(([, shadow]) =>
        [...shadow!.matchAll(/0 0 0 ([\d.]+)px/g)].map(([, wide]) => Number(wide)),
      ),
    )
    expect(line).toBeGreaterThan(0)
    expect(Number(rule.match(/--room:\s*([\d.]+)px/)?.[1])).toBeGreaterThanOrEqual(line)
    expect(rule).toMatch(/padding:\s*0 var\(--room\) var\(--room\)/)
  })

  it('says the plan beside an account, and once where the account goes by it', async () => {
    const [own] = codex.accounts
    codex.accounts = [
      { ...own!, email: 'ada@example.com', plan: 'Ultra' },
      { ...own!, id: 'second', plan: 'Ultra' },
    ]
    try {
      await page()
      expect(texts('.yl-prof__acct-top')).toEqual(['ada@example.comUltra', 'Ultra'])
    } finally {
      codex.accounts = [own!]
    }
  })

  it("names the model from the agent's own list and counts the account's use", async () => {
    await page()
    expect(texts('.yl-prof__model-name')).toEqual(['GPT-5.5'])
    expect(texts('.yl-prof__acct-sub')).toEqual([
      `1 chat · 3 turns · ${COMPACT.format(388)} tokens`,
    ])
  })

  it('shows dashes, not zeros, when the server gave no figures', async () => {
    stats = null
    await page()
    expect(texts('.yl-prof__big').map((text) => text.replace(/–+/, '–'))).toEqual([
      '–',
      '–',
      '–',
      '–',
    ])
    expect(texts('.yl-prof__since')[0]).toBe('Reading your chats…')
  })

  it('says when the totals could not be read, and reads them again when asked', async () => {
    failed = true
    await page()
    expect(texts('.yl-prof__since')[0]).toBe('Your totals could not be read.')
    const again = () =>
      [...host.querySelectorAll('button')].find((one) => one.textContent === 'Try again')
    failed = false
    await act(async () => {
      again()!.click()
    })
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
    expect(texts('.yl-prof__since')[0]).toBe(
      `On ${PRODUCT_NAME} since ${MONTH_YEAR.format(STATS.first!)}`,
    )
    expect(again()).toBeUndefined()
  })
})
