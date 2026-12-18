// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PRODUCT_NAME } from '../../product'

type Account = { id: string; signedIn: boolean | null }
const fake = vi.hoisted(() => ({
  known: true,
  signedIn: true as boolean | null,
  engine: true,
  opened: [] as string[],
}))

vi.mock('../../agents', () => {
  const agents = () => [
    {
      id: 'codex',
      name: 'Codex',
      installed: true,
      accounts: [{ id: 'a', signedIn: fake.signedIn } satisfies Account],
    },
  ]
  // The same object while nothing changed, as the real store gives: the React Compiler keeps
  // what it drew from it, so the card must not depend on a new object to notice a change.
  const kept = new Map<string, unknown>()
  const now = () => {
    const key = `${fake.known}|${fake.signedIn}`
    if (!kept.has(key)) kept.set(key, { known: fake.known, complete: fake.known, agents: agents() })
    return kept.get(key)
  }
  return {
    useAgents: now,
    settled: () => fake.known && fake.signedIn !== null,
    connected: (list: { accounts: Account[] }[]) =>
      list.some((agent) => agent.accounts.some((account) => account.signedIn)),
  }
})
vi.mock('../agentset/store', () => ({ canSetUp: () => fake.engine }))
vi.mock('../onboard/Onboarding', async () => {
  const { finishOnboard } = await import('../onboard/state')
  return {
    Onboarding: ({ onDone }: { onDone?: () => void }) => (
      <button
        className="welcome-done"
        onClick={() => {
          finishOnboard()
          onDone?.()
        }}
      >
        Done
      </button>
    ),
  }
})
vi.mock('../../chat/store', () => ({
  openLink: (url: string) => fake.opened.push(url),
  useChats: () => [],
  useChatsKnown: () => true,
}))
vi.mock('../sidebar/store', () => ({ usePlaces: () => [] }))

const { NewLook, CLOSED_KEY, ranClassic } = await import('./NewLook')
const { Welcome } = await import('../../Welcome')
const { HELP_LINKS } = await import('../../help')
const { resetOnboardForTests } = await import('../onboard/state')

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let host: HTMLElement

const draw = async (withWelcome = false) => {
  await act(async () => {
    root.render(
      <>
        {withWelcome && <Welcome />}
        <NewLook />
      </>,
    )
  })
}
const card = () => host.querySelector<HTMLElement>('.yl-agents')
const open = () => card()?.hasAttribute('data-open') ?? false
const button = (label: string) =>
  [...host.querySelectorAll('button')].find((one) => one.textContent === label)!
const restart = async (withWelcome = false) => {
  act(() => root.unmount())
  root = createRoot(host)
  await draw(withWelcome)
}

beforeEach(() => {
  localStorage.clear()
  localStorage.setItem('yolren.onboard.shell', 'page')
  resetOnboardForTests()
  Object.assign(fake, { known: true, signedIn: true, engine: true, opened: [] })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

describe('the new-look card', () => {
  it('shows once on an install that ran the classic interface, in the decided words', async () => {
    localStorage.setItem('harness.codeWrap', 'on')
    await draw()
    expect(open()).toBe(true)
    expect(card()!.querySelector('.yl-agents__title')!.textContent).toBe(
      `${PRODUCT_NAME} has a new look`,
    )
    expect(
      [...card()!.querySelectorAll('.yl-agents__line')].map((line) => line.textContent),
    ).toEqual(['Your chats, projects and accounts are all here.'])
  })

  it('never shows on a fresh install', async () => {
    localStorage.setItem('yolren.welcome', 'done')
    await draw()
    expect(card()).toBeNull()
    expect(ranClassic()).toBe(false)
  })

  it('goes for good with Close, also after a restart', async () => {
    localStorage.setItem('harness.theme', 'dark')
    await draw()
    await act(async () => button('Close').click())
    expect(open()).toBe(false)
    expect(localStorage.getItem(CLOSED_KEY)).not.toBeNull()
    await restart()
    expect(card()).toBeNull()
  })

  it('opens the release notes Help links to, and stays', async () => {
    localStorage.setItem('harness.theme', 'dark')
    await draw()
    await act(async () => button('What’s new').click())
    expect(fake.opened).toEqual([HELP_LINKS.find((link) => link.label === 'What’s new')!.url])
    expect(open()).toBe(true)
  })

  it('waits for the Welcome sheet: not while it is up, and after its Done', async () => {
    localStorage.setItem('harness.codeWrap', 'on')
    fake.signedIn = false
    await draw(true)
    expect(host.querySelector('.welcome-done')).not.toBeNull()
    expect(open()).toBe(false)
    // Signing in from the sheet keeps the sheet up: the card still waits.
    fake.signedIn = true
    await draw(true)
    expect(host.querySelector('.welcome-done')).not.toBeNull()
    expect(open()).toBe(false)
    await act(async () => host.querySelector<HTMLElement>('.welcome-done')!.click())
    expect(host.querySelector('.welcome-done')).toBeNull()
    expect(open()).toBe(true)
  })

  it('does not show while the Welcome sheet may still come up', async () => {
    localStorage.setItem('harness.codeWrap', 'on')
    fake.known = false
    await draw()
    expect(open()).toBe(false)
    // No agent signed in and the sheet never put away: the sheet comes first.
    fake.known = true
    fake.signedIn = false
    await draw()
    expect(open()).toBe(false)
  })
})
