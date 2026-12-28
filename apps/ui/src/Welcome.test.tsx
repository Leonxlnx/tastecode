// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const fake = vi.hoisted(() => ({
  can: true,
  chats: [] as unknown[],
  shell: undefined as Record<string, unknown> | undefined,
}))
vi.mock('./chat/store', () => ({ useChats: () => fake.chats, useChatsKnown: () => true }))
vi.mock('./features/sidebar/store', () => ({ usePlaces: () => PLACES }))
vi.mock('./features/agentset/store', () => ({ canSetUp: () => fake.can }))
vi.mock('./shell', () => ({ shellBridge: () => fake.shell }))
vi.mock('./features/onboard/Onboarding', () => ({
  Onboarding: ({ onGone }: { onGone: () => void }) => <button className="steps" onClick={onGone} />,
}))
const PLACES: unknown[] = []

const { Welcome, useWelcomeUp } = await import('./Welcome')
const state = await import('./features/onboard/state')

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let host: HTMLDivElement
let done = 0
let up = false
const Up = () => {
  up = useWelcomeUp()
  return null
}
const draw = () =>
  act(async () =>
    root.render(
      <>
        <Up />
        <Welcome onDone={() => (done += 1)} />
      </>,
    ),
  )
const steps = () => host.querySelector<HTMLElement>('.steps')

/** A Mac's shell; `own`: it gives the steps their window. */
function shell(own: boolean) {
  const said: string[] = []
  let closed = () => {}
  fake.shell = {
    openSetup: async () => {
      said.push('open')
      return own
    },
    noSetup: () => said.push('none'),
    onSetupClosed: (listener: () => void) => {
      closed = listener
      return () => {}
    },
  }
  return { said, close: () => act(() => closed()) }
}
/** What the steps' own window writes, as this one hears it. */
const elsewhere = (value: string) =>
  act(async () => {
    localStorage.setItem(state.ONBOARD_KEY, value)
    dispatchEvent(new StorageEvent('storage', { key: state.ONBOARD_KEY, newValue: value }))
  })

beforeEach(() => {
  localStorage.clear()
  state.resetOnboardForTests()
  Object.assign(fake, { can: true, chats: [], shell: undefined })
  done = 0
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

describe('the first start', () => {
  it('stands in this window where the shell has no other for it', async () => {
    await draw()
    expect(steps()).not.toBeNull()
    expect(up).toBe(true)
    await act(async () => {
      state.finishOnboard()
      steps()!.click()
    })
    expect(steps()).toBeNull()
    expect(done).toBe(1)
  })

  it('stands here, too, when the shell can’t give it one (a full screen)', async () => {
    const { said } = shell(false)
    await draw()
    expect(said).toEqual(['open'])
    expect(steps()).not.toBeNull()
  })

  it('leaves it to its own window, and goes on when that is through', async () => {
    const { said } = shell(true)
    await draw()
    expect(said).toEqual(['open'])
    expect(steps()).toBeNull()
    expect(up).toBe(true)
    await elsewhere('look')
    expect(said).toEqual(['open'])
    expect(done).toBe(0)
    await elsewhere('done')
    expect(done).toBe(1)
    expect(up).toBe(false)
  })

  it('is over when its window is closed', async () => {
    const { close } = shell(true)
    await draw()
    close()
    expect(state.onboardKept()).toBe('done')
    expect(done).toBe(1)
  })

  it('tells a shell that waits when there is none', async () => {
    const { said } = shell(true)
    fake.chats = [{}]
    await draw()
    expect(said).toEqual(['none'])
    expect(steps()).toBeNull()
  })

  it('comes up again when it is asked for in Settings', async () => {
    const { said } = shell(true)
    fake.chats = [{}]
    await draw()
    await act(async () => state.showOnboardAgain())
    expect(said).toEqual(['none', 'open'])
  })
})
