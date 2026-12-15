// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { ChatInfo } from '@yolren/contracts'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { COMPACT_SENTENCE, ContextMeter } from './ContextMeter'

const info = (context?: { used: number; max: number }, compact?: boolean) =>
  ({
    setup: { agent: 'a', model: '', effort: '', mode: 'auto' },
    tasks: [],
    files: [],
    turns: 1,
    worked: 0,
    tokens: { in: 0, out: 0, cached: 0 },
    cost: 0,
    ...(context ? { context } : {}),
    ...(compact === undefined ? {} : { can: { compact } }),
  }) as ChatInfo

// happy-dom has no popovers; the hints open themselves as one (Tip.tsx).
HTMLElement.prototype.showPopover ??= () => {}
// Nor the motion the menu's rows use.
const proto = HTMLElement.prototype as unknown as Record<string, unknown>
proto['getAnimations'] ??= () => []
proto['animate'] ??= () => ({
  finished: Promise.resolve(),
  cancel: () => {},
  finish: () => {},
  addEventListener: () => {},
  onfinish: null,
})

let root: Root | null = null

async function draw(chat: ChatInfo, busy = false, onCompact = vi.fn()) {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  // Menus open in the app's frame (ChoiceMenu: the anchor's `.nd`).
  const host = document.createElement('div')
  host.className = 'nd'
  document.body.append(host)
  root = createRoot(host)
  await act(async () =>
    root!.render(<ContextMeter info={chat} busy={busy} onCompact={onCompact} />),
  )
  return { host, onCompact }
}

afterEach(async () => {
  await act(async () => root?.unmount())
  root = null
  document.body.replaceChildren()
})

describe('the context meter', () => {
  it('shows nothing for an agent that reports no context', async () => {
    const { host } = await draw(info(undefined, true))
    expect(host.innerHTML).toBe('')
  })

  it('says fine, getting full or nearly full, with the figures', async () => {
    for (const [used, level, words] of [
      [42_000, 'fine', 'Fine · 42k of 200k tokens · 21%'],
      [120_000, 'filling', 'Getting full · 120k of 200k tokens · 60%'],
      [181_000, 'full', 'Nearly full · 181k of 200k tokens · 91%'],
    ] as const) {
      const { host } = await draw(info({ used, max: 200_000 }))
      const meter = host.querySelector('.yl-chat__ctx')!
      expect(meter.getAttribute('data-level')).toBe(level)
      expect(meter.getAttribute('aria-label')).toBe(`Context: ${words}`)
      await act(async () => root?.unmount())
    }
  })

  it('offers nothing to press where the agent cannot compact', async () => {
    for (const compact of [undefined, false]) {
      const { host } = await draw(info({ used: 150_000, max: 200_000 }, compact))
      expect(host.querySelector('button')).toBeNull()
      // Still reachable by keyboard, so its figures can be read.
      expect(host.querySelector('.yl-chat__ctx')?.getAttribute('tabindex')).toBe('0')
      await act(async () => root?.unmount())
    }
  })

  it('compacts where the agent can, after saying what it does', async () => {
    const { host, onCompact } = await draw(info({ used: 150_000, max: 200_000 }, true))
    const meter = host.querySelector<HTMLButtonElement>('button.yl-chat__ctx')!
    await act(async () => meter.click())
    const compact = [...document.querySelectorAll<HTMLElement>('[role="button"], button')].find(
      (one) => one.textContent?.includes('Compact now'),
    )
    expect(compact).toBeDefined()
    // Only the action: no empty-search line in a menu without choices.
    expect(document.body.textContent).not.toContain('Nothing matches')
    await act(async () => compact!.click())
    expect(document.body.textContent).toContain(COMPACT_SENTENCE)
    expect(onCompact).not.toHaveBeenCalled()
    const confirm = [
      ...document.querySelectorAll<HTMLButtonElement>('.yl-cm__confirm button'),
    ].find((one) => one.textContent === 'Compact')
    await act(async () => confirm!.click())
    expect(onCompact).toHaveBeenCalledTimes(1)
  })
})
