// @vitest-environment happy-dom
import type { Agent } from '@yolren/contracts'
import { act, createRef } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const model = (id: string, family?: string, isDefault = false) => ({
  id,
  name: id.toUpperCase(),
  efforts: [],
  ...(family ? { family } : {}),
  ...(isDefault ? { default: true } : {}),
})
const claude: Agent = {
  id: 'claude-code',
  name: 'Claude Code',
  installed: true,
  active: 'default',
  chosen: 'default',
  accounts: [{ id: 'default', builtIn: true, signedIn: true, limits: [], standing: 'ready' }],
  models: [
    model('opus-5-5', 'opus', true),
    model('sonnet-5-5', 'sonnet'),
    model('opus-4-8', 'opus'),
    model('opus-4-7', 'opus'),
    model('sonnet-4-6', 'sonnet'),
  ],
}
const roster = { known: true, complete: true, agents: [claude] }
vi.mock('./agents', () => ({
  useAgents: () => roster,
  agentsNow: () => roster,
  logoFor: () => '',
}))
const fast = { offered: false }
vi.mock('./features/agentset/fast', () => ({
  FastRow: () => (fast.offered ? <div data-row="fast" /> : null),
  fastTierOf: () => (fast.offered ? { id: 'priority', name: 'Fast' } : undefined),
  toggleFast: () => {},
}))
const askSettings = vi.hoisted(() => vi.fn<(section: string) => void>())
vi.mock('./settingsAsk', () => ({ askSettings }))
// The row highlight glides with the Web Animations API, which the test page lacks.
vi.mock('./menu', () => ({ light: () => {} }))

const { ModelPicker } = await import('./ModelPicker')
const { modelKey } = await import('./models')

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let host: HTMLDivElement

beforeEach(() => {
  localStorage.clear()
  host = document.createElement('div')
  host.className = 'nd'
  document.body.append(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

const onClose = vi.fn<(returnFocus: boolean) => void>()

function open(value: string, tiers = false) {
  const anchor = createRef<HTMLButtonElement>()
  function Harness() {
    return (
      <>
        <div className="nd-main">
          <button ref={anchor}>model</button>
        </div>
        <ModelPicker
          open
          fromKeys={false}
          anchor={anchor}
          value={value}
          tiers={tiers}
          onSelect={() => {}}
          onClose={onClose}
        />
      </>
    )
  }
  act(() => root.render(<Harness />))
  // The picker portals into the anchor's `.nd` once it has found it: render once more.
  act(() => root.render(<Harness />))
  const provider = host.querySelector<HTMLElement>('[data-row="provider:claude-code"]')!
  if (provider.getAttribute('aria-expanded') === 'false') act(() => provider.click())
}

/** The rows found for what is typed into the search. */
function search(text: string) {
  const input = host.querySelector<HTMLInputElement>('.yl-mp__input')!
  act(() => {
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    set.call(input, text)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  return [...host.querySelectorAll('[data-row^="found:"]')].map((row) =>
    row.getAttribute('data-row'),
  )
}

/** The model names in the open, uncollapsed part of the list, in order. */
const visible = () =>
  [...host.querySelectorAll<HTMLElement>('.yl-mp__list [data-row^="model:"]')]
    .filter((row) => !row.closest('[inert]'))
    .map((row) => row.textContent?.replace(/[^A-Z0-9-]/g, ''))

describe('no model of its own, where that is a choice too', () => {
  const show = (on: boolean, onPick = () => {}) => {
    const anchor = createRef<HTMLButtonElement>()
    const page = (
      <>
        <button ref={anchor}>model</button>
        <ModelPicker
          open
          fromKeys={false}
          anchor={anchor}
          value=""
          last={{ on, onPick }}
          onSelect={() => {}}
          onClose={onClose}
        />
      </>
    )
    act(() => root.render(page))
    act(() => root.render(<>{page}</>))
    return host.querySelector<HTMLElement>('[data-row="last"]')
  }

  it('is the first row, checked while it holds', () => {
    const row = show(true)!
    expect(row.textContent).toBe('Last used')
    expect(row.getAttribute('aria-selected')).toBe('true')
    expect(host.querySelector('[data-row]')).toBe(row)
  })

  it('is picked and closes the menu', () => {
    const picked = vi.fn<() => void>()
    const row = show(false, picked)!
    act(() => row.click())
    expect(picked).toHaveBeenCalledOnce()
    expect(onClose).toHaveBeenCalledWith(false, true)
  })

  it('is no row in the chat box', () => {
    open('claude-code:opus-5-5')
    expect(host.querySelector('[data-row="last"]')).toBeNull()
  })
})

describe('the model’s detail card', () => {
  const rect = (left: number, right: number) =>
    ({
      left,
      right,
      top: 400,
      bottom: 700,
      width: right - left,
      height: 300,
      x: left,
      y: 400,
    }) as DOMRect
  const place = (column: [number, number]) => {
    // The test page has no `translate` in computed styles.
    const real = window.getComputedStyle.bind(window)
    vi.spyOn(window, 'getComputedStyle').mockImplementation(
      (el: Element) =>
        new Proxy(real(el), {
          get: (style, key) => (key === 'translate' ? 'none' : Reflect.get(style, key)),
        }),
    )
    return vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: Element,
    ) {
      if (this.classList.contains('nd-main')) return rect(...column)
      if (this.classList.contains('yl-mp')) return rect(column[0] + 20, column[0] + 300)
      return rect(0, 0)
    })
  }

  afterEach(() => {
    vi.restoreAllMocks()
    vi.useRealTimers()
  })

  const card = () => {
    const row = host.querySelector<HTMLElement>('.yl-mp__list [data-row^="model:"]')!
    act(() => {
      row.dispatchEvent(new MouseEvent('pointerover', { bubbles: true }))
    })
    act(() => vi.advanceTimersByTime(300))
    return host.querySelector<HTMLElement>('.yl-mpi')!
  }

  it('is left out when the chat’s column has no room beside the menu (a side panel beside it)', () => {
    // 19 Dec, 903 px with Files open: the card floated over the Files panel.
    vi.useFakeTimers()
    place([300, 640])
    open(modelKey('claude-code', 'opus-5-5'))
    expect(card().hasAttribute('data-no-room')).toBe(true)
  })

  it('shows beside the menu when the column has room', () => {
    vi.useFakeTimers()
    place([0, 1000])
    open(modelKey('claude-code', 'opus-5-5'))
    const shown = card()
    expect(shown.hasAttribute('data-no-room')).toBe(false)
    expect(shown.dataset['side']).toBe('right')
  })

  it.each([
    'Mistral Large 3 Instruct 2611 (free, 262k context, through the gateway)',
    // Capitals: 202 px of the card's 182.
    'QWEN3.5-CODER-480B-MAX',
  ])('has a long name whole and on lines of its own, not running out over the list', (long) => {
    vi.useFakeTimers()
    place([0, 1000])
    const [first, ...others] = claude.models!
    roster.agents = [{ ...claude, models: [{ ...first!, name: long }, ...others] }]
    try {
      open(modelKey('claude-code', 'opus-5-5'))
      const name = card().querySelector('.yl-mpi__name')!
      expect(name.textContent).toBe(long)
      // What swaps letter by letter is one line, however long.
      expect(name.querySelector('.nd-swap')).toBeNull()
    } finally {
      roster.agents = [claude]
    }
  })
})

describe('Connect a provider', () => {
  // Enter closed the menu and did nothing else; only a click opened Settings.
  it('opens Settings with Enter as it does with a click', () => {
    open(modelKey('claude-code', 'opus-5-5'))
    const input = host.querySelector<HTMLInputElement>('.yl-mp__input')!
    const press = (key: string) =>
      act(() => {
        input.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
      })
    // It's the last row: up from the search field.
    press('ArrowUp')
    expect(input.getAttribute('aria-activedescendant')).toMatch(/connect$/)
    askSettings.mockClear()
    onClose.mockClear()
    press('Enter')
    expect(askSettings).toHaveBeenCalledExactlyOnceWith('agents')
    expect(onClose).toHaveBeenCalledExactlyOnceWith(false)
    act(() => host.querySelector<HTMLElement>('[data-row="connect"]')!.click())
    expect(askSettings).toHaveBeenCalledTimes(2)
  })
})

describe('the Fast switch', () => {
  it('is there only where its owner sends a tier: a side chat and a schedule send none', () => {
    fast.offered = true
    try {
      open(modelKey('claude-code', 'opus-5-5'))
      expect(host.querySelector('[data-row="fast"]')).toBeNull()
      act(() => root.unmount())
      root = createRoot(host)
      open(modelKey('claude-code', 'opus-5-5'), true)
      expect(host.querySelector('[data-row="fast"]')).not.toBeNull()
    } finally {
      fast.offered = false
    }
  })
})

describe('the models there to pick from as it opens', () => {
  const unfolded = () =>
    host.querySelector('[data-row="provider:claude-code"]')!.getAttribute('aria-expanded')

  it('are those of the agent in use, or else the ones used before', () => {
    const inUse = modelKey('claude-code', 'opus-5-5')
    const anchor = createRef<HTMLButtonElement>()
    const draw = (shown: boolean) => {
      const picker = (
        <>
          <button ref={anchor}>model</button>
          <ModelPicker
            open={shown}
            fromKeys={false}
            anchor={anchor}
            value={inUse}
            onSelect={() => {}}
            onClose={onClose}
          />
        </>
      )
      act(() => root.render(picker))
      act(() => root.render(picker))
    }
    draw(true)
    expect(unfolded()).toBe('true')
    expect(visible()).toEqual(['OPUS-5-5', 'SONNET-5-5'])
    act(() => host.querySelector<HTMLElement>('[data-row^="model:"]')!.click())
    draw(false)
    draw(true)
    // Used now: it stands under Recent, and the list stays short.
    expect(host.querySelector(`[data-row="recent:${inUse}"]`)).not.toBeNull()
    expect(unfolded()).toBe('false')
  })
})

describe('the model picker’s older generations', () => {
  it('shows the current generation of each family and folds the rest under one row', () => {
    open(modelKey('claude-code', 'opus-5-5'))
    expect(visible()).toEqual(['OPUS-5-5', 'SONNET-5-5'])
    const older = host.querySelector<HTMLElement>('[data-row="older:claude-code"]')!
    expect(older.textContent).toContain('Older models')
    expect(older.getAttribute('aria-expanded')).toBe('false')
    act(() => older.click())
    expect(older.getAttribute('aria-expanded')).toBe('true')
    expect(visible()).toEqual(['OPUS-5-5', 'SONNET-5-5', 'OPUS-4-8', 'OPUS-4-7', 'SONNET-4-6'])
  })

  it('caps its list by the room it has, so opened older models scroll inside it', () => {
    open(modelKey('claude-code', 'opus-5-5'))
    const list = host.querySelector<HTMLElement>('.yl-mp__view')!
    // Placed with room to spare, it still has a cap: growth later scrolls instead of overflowing.
    expect(list.style.maxHeight).toMatch(/^min\(336px, \d+px\)$/)
  })

  it('keeps the model in use in view whatever its age', () => {
    open(modelKey('claude-code', 'opus-4-7'))
    expect(visible()).toEqual(['OPUS-5-5', 'SONNET-5-5', 'OPUS-4-7'])
  })

  it('finds older models by search', () => {
    open(modelKey('claude-code', 'opus-5-5'))
    expect(search('4-8')).toEqual([`found:${modelKey('claude-code', 'opus-4-8')}`])
  })

  it('finds a model by its provider and its own name together', () => {
    open(modelKey('claude-code', 'opus-5-5'))
    expect(search('claude sonnet')).toEqual([
      `found:${modelKey('claude-code', 'sonnet-5-5')}`,
      `found:${modelKey('claude-code', 'sonnet-4-6')}`,
    ])
    expect(search('claude gpt')).toEqual([])
  })
})
