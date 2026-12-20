// @vitest-environment happy-dom
import { act, type RefObject } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// React's act() outside a test renderer.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

// The agent can dictate, as the server would say for Codex: only the build switch decides.
const inBuild = vi.hoisted(() => ({ on: false }))
vi.mock('./voice', async (original) => ({
  ...(await original<typeof import('./voice')>()),
  get DICTATION_IN_BUILD() {
    return inBuild.on
  },
  useVoiceAvailable: () => true,
  checkVoice: () => {},
}))
vi.mock('../../ResourceMenu', () => ({
  useResourceMenu: () => ({ menu: null, start: [], serving: false }),
}))
vi.mock('../../Tip', () => ({ Tip: () => null }))

const { useComposerExtras } = await import('./index')

function Row() {
  const field = { current: null } as RefObject<HTMLDivElement | null>
  const form = { current: null } as RefObject<HTMLFormElement | null>
  const extras = useComposerExtras({
    chat: null,
    cwd: '',
    agent: 'codex',
    account: undefined,
    busy: false,
    field,
    form,
    place: () => document.createRange(),
  } as unknown as Parameters<typeof useComposerExtras>[0])
  return <div className="yl-chat__row">{extras.voice}</div>
}

let root: Root
let host: HTMLElement

beforeEach(() => {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
})

describe('dictation in v1', () => {
  it('is not offered: no microphone in the chat box, even for an agent that can dictate', async () => {
    inBuild.on = false
    await act(async () => root.render(<Row />))
    expect(host.querySelector('[aria-label="Dictate"]')).toBeNull()
    // The row keeps the slot's room, so the model and send stay where they were.
    expect(host.querySelector('.yl-chat__row > .f-composer-voice')).not.toBeNull()
  })

  it('comes back with the build switch (VITE_DICTATION=1)', async () => {
    inBuild.on = true
    await act(async () => root.render(<Row />))
    expect(host.querySelector('[aria-label="Dictate"]')).not.toBeNull()
  })
})
