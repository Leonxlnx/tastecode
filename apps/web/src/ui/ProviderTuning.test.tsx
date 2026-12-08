// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import type { Capabilities, Model, ProviderId, ProviderStatus } from '@harness/contracts'
import { choicesFor } from '../model-catalog.js'
import { TestTransport } from '../../../ui/src/engine/lib/test-transport.js'
import {
  formatTokens,
  ProviderTuning,
  ProviderTuningSkeleton,
  useAccountContextSettings,
  useProviderContextSettings,
  useAccountRuntimeSettings,
  useProviderRuntimeSettings,
} from './ProviderTuning.js'

type TuningProps = Parameters<typeof ProviderTuning>[0]

const baseCapabilities: Capabilities = {
  steer: true,
  fork: true,
  interrupt: true,
  reasoningItems: true,
  approvals: true,
  images: true,
}

const claude: ProviderStatus = {
  id: 'claude-code',
  displayName: 'Claude Code',
  installed: true,
  auth: 'authenticated',
  capabilities: {
    ...baseCapabilities,
    autoReview: true,
    context: {
      windows: [200_000, 1_000_000],
      compaction: true,
      compactionOff: true,
      defaultCompactAt: 93,
      latestCompactAt: 93,
    },
  },
}

const codex: ProviderStatus = {
  id: 'codex',
  displayName: 'Codex',
  installed: true,
  auth: 'authenticated',
  capabilities: {
    ...baseCapabilities,
    autoReview: true,
    context: {
      windows: [272_000, 872_000],
      compaction: true,
      compactionOff: false,
      defaultCompactAt: 90,
      latestCompactAt: 90,
    },
  },
}

const grok: ProviderStatus = {
  id: 'grok',
  displayName: 'Grok',
  installed: true,
  auth: 'authenticated',
  capabilities: {
    ...baseCapabilities,
    context: { windows: [256_000], compaction: true, compactionOff: false, defaultCompactAt: 80 },
  },
}

function model(id: string, displayName: string, efforts: string[] = []): Model {
  return {
    id,
    displayName,
    isDefault: false,
    reasoningEfforts: efforts,
    ...(efforts.length > 0 ? { defaultReasoningEffort: 'medium' } : {}),
    serviceTiers: [],
  }
}

function modelsFor(provider: ProviderId, models: Model[]) {
  return choicesFor({ provider, sourceName: '', mark: 'anthropic' }, models)
}

const claudeModels = modelsFor('claude-code', [
  model('opus', 'Opus', ['low', 'medium', 'high']),
  model('sonnet', 'Sonnet', ['low', 'medium', 'high']),
  model('haiku', 'Haiku'),
])

function renderTuning(overrides: Partial<TuningProps> = {}) {
  const props: TuningProps = {
    provider: claude,
    models: claudeModels,
    pinned: undefined,
    onPinnedChange: vi.fn(),
    access: 'auto-review',
    onAccessChange: vi.fn(),
    context: { phase: 'ready', settings: {} },
    onContextChange: vi.fn(),
    ...overrides,
  }
  const view = render(<ProviderTuning {...props} />)
  return {
    props,
    rerender: (next: Partial<TuningProps>) => {
      Object.assign(props, next)
      view.rerender(<ProviderTuning {...props} />)
    },
  }
}

/** A closed row is one button named after its setting and the value it holds. */
function trigger(setting: string) {
  return screen.getByRole('button', { name: new RegExp(`^${setting}: `) })
}

function openPanel(setting: string, role: 'dialog' | 'menu' = 'dialog') {
  fireEvent.click(trigger(setting))
  return screen.getByRole(role, { name: setting })
}

function slider(name: string) {
  return screen.getByRole('slider', { name })
}

function press(element: HTMLElement, key: string) {
  fireEvent.keyDown(element, { key })
  fireEvent.keyUp(element, { key })
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('formatTokens', () => {
  it('names windows the way providers advertise them', () => {
    expect(formatTokens(200_000)).toBe('200K')
    expect(formatTokens(272_000)).toBe('272K')
    expect(formatTokens(1_000_000)).toBe('1M')
    expect(formatTokens(1_500_000)).toBe('1.5M')
  })
})

describe('provider defaults at a glance', () => {
  it('shows one value per setting and keeps every control closed', () => {
    renderTuning({ pinned: { model: 'opus', effort: 'high' } })
    const defaults = screen.getByRole('group', { name: 'Claude Code defaults' })
    expect(
      within(defaults)
        .getAllByRole('button')
        .map((button) => button.getAttribute('aria-label')),
    ).toEqual([
      'Claude Code default model: Opus',
      'Claude Code default effort: High',
      'Claude Code default access: Auto-review',
      'Claude Code context: Compacts at 93%',
    ])
    // Each value is the settings inline select, not a box of its own.
    for (const button of within(defaults).getAllByRole('button')) {
      expect(button.classList.contains('set-select--inline')).toBe(true)
    }
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.queryByRole('menu')).toBeNull()
    expect(screen.queryByRole('slider')).toBeNull()
  })

  it('keeps the names and holds every value as a placeholder until the account is known', () => {
    const { rerender } = renderTuning({ pending: true })
    const defaults = screen.getByRole('group', { name: 'Claude Code defaults' })
    expect(defaults.getAttribute('aria-busy')).toBe('true')
    expect(within(defaults).queryByRole('button')).toBeNull()
    // Settings sub-rows on the shared leader, each wired to the mark.
    expect(
      Array.from(defaults.querySelectorAll('.set-subrow__name'), (label) => label.textContent),
    ).toEqual(['Model', 'Effort', 'Access', 'Context'])
    for (const row of defaults.querySelectorAll('.provider-tune__row')) {
      expect(row.classList.contains('set-subrow')).toBe(true)
      expect(row.querySelector(':scope > .set-leader')?.getAttribute('aria-hidden')).toBe('true')
    }
    expect(defaults.querySelectorAll('.tune-skeleton')).toHaveLength(4)

    rerender({ pending: false })
    expect(defaults.hasAttribute('aria-busy')).toBe(false)
    expect(defaults.querySelector('.tune-skeleton')).toBeNull()
    expect(within(defaults).getAllByRole('button')).toHaveLength(4)
  })

  it('draws the frame of the defaults before any provider is known', () => {
    const { container } = render(<ProviderTuningSkeleton />)
    const frame = container.querySelector('.provider-tune')!
    expect(frame.getAttribute('aria-hidden')).toBe('true')
    expect(frame.textContent).toBe('ModelLoadingEffortLoadingAccessLoadingContextLoading')
    expect(frame.querySelectorAll('.skeleton')).toHaveLength(4)
  })
})

describe('provider default model', () => {
  it('pins a model, keeps the pinned effort across models, and returns to the last used', () => {
    const { props, rerender } = renderTuning()
    expect(trigger('Claude Code default model').textContent).toBe('Last used')

    let panel = openPanel('Claude Code default model')
    const lastUsed = within(panel).getByRole('button', { name: 'Last used' })
    expect(lastUsed.getAttribute('aria-pressed')).toBe('true')
    expect(document.getElementById(lastUsed.getAttribute('aria-describedby')!)?.textContent).toBe(
      'New chats keep the model you used last',
    )

    fireEvent.click(within(panel).getByRole('button', { name: 'Opus' }))
    expect(props.onPinnedChange).toHaveBeenLastCalledWith({ model: 'opus' })
    expect(screen.queryByRole('dialog')).toBeNull()

    rerender({ pinned: { model: 'opus', effort: 'high' } })
    panel = openPanel('Claude Code default model')
    fireEvent.click(within(panel).getByRole('button', { name: 'Haiku' }))
    // Haiku has no effort levels; the pin stays for the next model that does.
    expect(props.onPinnedChange).toHaveBeenLastCalledWith({ model: 'haiku', effort: 'high' })

    panel = openPanel('Claude Code default model')
    fireEvent.click(within(panel).getByRole('button', { name: 'Last used' }))
    expect(props.onPinnedChange).toHaveBeenLastCalledWith({ effort: 'high' })
    expect(screen.queryByRole('dialog')).toBeNull()

    rerender({ pinned: { model: 'opus' } })
    panel = openPanel('Claude Code default model')
    fireEvent.click(within(panel).getByRole('button', { name: 'Last used' }))
    expect(props.onPinnedChange).toHaveBeenLastCalledWith(undefined)
  })

  it('names a pin the picker no longer offers instead of hiding it', () => {
    renderTuning({ pinned: { model: 'opus-old' }, pinnedName: 'Opus 4' })
    expect(trigger('Claude Code default model').textContent).toBe('Opus 4 (unavailable)')
    const panel = openPanel('Claude Code default model')
    const stale = within(panel).getByRole('button', { name: 'Opus 4 (unavailable)' })
    expect(stale.hasAttribute('disabled')).toBe(true)
    expect(stale.getAttribute('aria-pressed')).toBe('true')
  })
})

describe('provider default effort', () => {
  const codexModels = modelsFor('codex', [
    model('gpt-mini', 'GPT Mini', ['low', 'medium', 'high']),
    model('gpt-pro', 'GPT Pro', ['minimal', 'low', 'medium', 'high', 'xhigh']),
  ])

  it('starts on the last used effort and pins one under any model', () => {
    const { props, rerender } = renderTuning({ models: codexModels })
    const closed = trigger('Claude Code default effort')
    expect(closed.textContent).toBe('Last used')
    expect(closed.querySelector('.effort-glyph')).toBeNull()

    const panel = openPanel('Claude Code default effort')
    const lastUsed = within(panel).getByRole('button', { name: 'Last used' })
    expect(lastUsed.getAttribute('aria-pressed')).toBe('true')
    expect(document.getElementById(lastUsed.getAttribute('aria-describedby')!)?.textContent).toBe(
      'New chats keep the effort you used last',
    )
    // The last used model could be either, so every level either offers is there.
    expect(
      within(panel)
        .getAllByRole('button')
        .map((button) => button.getAttribute('aria-label')),
    ).toEqual(['Last used', 'Minimal', 'Low', 'Medium', 'High', 'Extra High'])

    fireEvent.click(within(panel).getByRole('button', { name: 'Extra High' }))
    expect(props.onPinnedChange).toHaveBeenLastCalledWith({ effort: 'xhigh' })
    expect(screen.queryByRole('dialog')).toBeNull()

    rerender({ pinned: { effort: 'xhigh' } })
    expect(trigger('Claude Code default effort').getAttribute('aria-label')).toBe(
      'Claude Code default effort: Extra High',
    )
    expect(trigger('Claude Code default model').textContent).toBe('Last used')
    expect(
      trigger('Claude Code default effort').querySelectorAll('.effort-glyph > [data-lit]'),
    ).toHaveLength(5)

    fireEvent.click(
      within(openPanel('Claude Code default effort')).getByRole('button', { name: 'Last used' }),
    )
    expect(props.onPinnedChange).toHaveBeenLastCalledWith(undefined)
  })

  it("offers the pinned model's own levels and shows where a pin it lacks lands", () => {
    const { props } = renderTuning({
      models: codexModels,
      pinned: { model: 'gpt-mini', effort: 'xhigh' },
    })
    expect(trigger('Claude Code default effort').textContent).toBe('High')

    const panel = openPanel('Claude Code default effort')
    expect(
      within(panel)
        .getAllByRole('button')
        .map((button) => button.getAttribute('aria-label')),
    ).toEqual(['Last used', 'Low', 'Medium', 'High'])
    expect(within(panel).getByRole('button', { name: 'High' }).getAttribute('aria-pressed')).toBe(
      'true',
    )

    fireEvent.click(within(panel).getByRole('button', { name: 'Low' }))
    expect(props.onPinnedChange).toHaveBeenLastCalledWith({ model: 'gpt-mini', effort: 'low' })

    fireEvent.click(
      within(openPanel('Claude Code default effort')).getByRole('button', { name: 'Last used' }),
    )
    expect(props.onPinnedChange).toHaveBeenLastCalledWith({ model: 'gpt-mini' })
  })

  it('has no row where the models offer no effort levels', () => {
    const { rerender } = renderTuning({ pinned: { model: 'haiku', effort: 'high' } })
    const defaults = screen.getByRole('group', { name: 'Claude Code defaults' })
    expect(
      Array.from(defaults.querySelectorAll('.set-subrow__name'), (label) => label.textContent),
    ).toEqual(['Model', 'Access', 'Context'])

    rerender({ pinned: undefined, models: modelsFor('claude-code', [model('haiku', 'Haiku')]) })
    expect(screen.queryByRole('button', { name: /^Claude Code default effort: / })).toBeNull()
  })
})

describe('provider default access', () => {
  const modes = (menu: HTMLElement) =>
    within(menu)
      .getAllByRole('menuitemradio')
      .map((item) => item.querySelector('.menu__label')?.textContent)

  it('offers auto-review only where the engine has a reviewer', () => {
    renderTuning({ provider: grok, models: [], access: 'full' })
    expect(modes(openPanel('Grok default access', 'menu'))).toEqual([
      'Ask first',
      'Auto-approve',
      'Full access',
    ])
  })

  it('shows the chosen mode with its icon and colour', () => {
    const { rerender } = renderTuning()
    const closed = trigger('Claude Code default access')
    expect(closed.textContent).toBe('Auto-review')
    expect(closed.querySelector('.tune-value')?.getAttribute('data-tone')).toBe('auto-review')
    expect(closed.querySelector('svg.tune-value__icon')).not.toBeNull()

    rerender({ access: 'full' })
    expect(closed.getAttribute('aria-label')).toBe('Claude Code default access: Full access')
    expect(closed.querySelector('.tune-value')?.getAttribute('data-tone')).toBe('full')
  })

  it('changes from the menu and closes it', () => {
    const { props } = renderTuning()
    const menu = openPanel('Claude Code default access', 'menu')
    expect(modes(menu)).toEqual(['Ask first', 'Auto-approve', 'Auto-review', 'Full access'])
    const selected = within(menu).getByRole('menuitemradio', { name: /^Auto-review/ })
    expect(selected.getAttribute('aria-checked')).toBe('true')
    expect(selected.textContent).toContain('Claude Code reviews elevated actions')

    fireEvent.click(within(menu).getByRole('menuitemradio', { name: /^Ask first/ }))
    expect(props.onAccessChange).toHaveBeenLastCalledWith('ask')
    expect(screen.queryByRole('menu')).toBeNull()
  })
})

describe('provider context', () => {
  it('starts on the engine default and moves the compaction point with the keyboard', () => {
    const { props } = renderTuning()
    expect(trigger('Claude Code context').textContent).toBe('Compacts at 93%')
    const panel = openPanel('Claude Code context')
    const point = within(panel).getByRole('slider', { name: 'Claude Code compaction point' })
    expect(point.getAttribute('aria-valuenow')).toBe('93')
    expect(point.getAttribute('aria-valuetext')).toBe('Compacts at 93% of the window, the default')
    expect(within(panel).queryByRole('button', { name: /Reset Claude Code context/ })).toBeNull()

    press(point, 'ArrowLeft')
    expect(props.onContextChange).toHaveBeenLastCalledWith({ compactAt: 92 })
    press(point, 'Home')
    expect(props.onContextChange).toHaveBeenLastCalledWith({ compactAt: 10 })
    // The latest point Claude honours is its own default, which is no setting at all.
    press(point, 'End')
    expect(props.onContextChange).toHaveBeenCalledTimes(2)
  })

  it('updates the closed row while the point moves', () => {
    renderTuning()
    const closed = trigger('Claude Code context')
    const ring = closed.querySelector<SVGElement>('.ctx-glyph')!
    expect(ring.style.getPropertyValue('--at')).toBe('93')
    openPanel('Claude Code context')
    fireEvent.keyDown(slider('Claude Code compaction point'), { key: 'Home' })
    expect(ring.style.getPropertyValue('--at')).toBe('10')
    expect(closed.getAttribute('aria-label')).toBe('Claude Code context: Compacts at 10%')
  })

  it('stores the engine default as no setting, and resets a custom point', () => {
    const { props } = renderTuning({
      context: { phase: 'ready', settings: { 'claude-code': { compactAt: 92 } } },
    })
    expect(trigger('Claude Code context').textContent).toBe('Compacts at 92%')
    openPanel('Claude Code context')
    const point = slider('Claude Code compaction point')
    expect(point.getAttribute('aria-valuetext')).toBe('Compacts at 92% of the window')

    press(point, 'ArrowRight')
    expect(props.onContextChange).toHaveBeenLastCalledWith({})

    press(point, 'Delete')
    expect(props.onContextChange).toHaveBeenCalledTimes(2)
    expect(props.onContextChange).toHaveBeenLastCalledWith({})

    fireEvent.click(
      screen.getByRole('button', { name: 'Reset Claude Code context to its defaults' }),
    )
    expect(props.onContextChange).toHaveBeenLastCalledWith({})
  })

  it('keeps the compaction point when the window changes', () => {
    const { props } = renderTuning({
      context: { phase: 'ready', settings: { 'claude-code': { compactAt: 70 } } },
    })
    const panel = openPanel('Claude Code context')
    const windows = within(panel).getByRole('radiogroup', { name: 'Claude Code context window' })
    const sizes = within(windows).getAllByRole('radio')
    expect(sizes.map((size) => size.textContent)).toEqual(['Auto', '200K', '1M'])
    expect(sizes.map((size) => size.getAttribute('aria-checked'))).toEqual([
      'true',
      'false',
      'false',
    ])
    fireEvent.click(within(windows).getByRole('radio', { name: '1M' }))
    expect(props.onContextChange).toHaveBeenLastCalledWith({ window: 1_000_000, compactAt: 70 })
    fireEvent.keyDown(sizes[0]!, { key: 'ArrowRight' })
    expect(props.onContextChange).toHaveBeenLastCalledWith({ window: 200_000, compactAt: 70 })
  })

  it('hands the window back to the model with Auto', () => {
    const { props } = renderTuning({
      context: {
        phase: 'ready',
        settings: { 'claude-code': { window: 1_000_000, compactAt: 70 } },
      },
    })
    expect(trigger('Claude Code context').textContent).toBe('1M · compacts at 70%')
    openPanel('Claude Code context')
    expect(screen.getByRole('radio', { name: '1M' }).getAttribute('aria-checked')).toBe('true')
    fireEvent.click(screen.getByRole('radio', { name: 'Auto' }))
    expect(props.onContextChange).toHaveBeenLastCalledWith({ compactAt: 70 })
  })

  it('switches automatic compaction off and back where the engine allows it', () => {
    const { props, rerender } = renderTuning()
    openPanel('Claude Code context')
    const auto = screen.getByRole('switch', { name: 'Compact Claude Code chats automatically' })
    expect(auto.getAttribute('aria-checked')).toBe('true')
    fireEvent.click(auto)
    expect(props.onContextChange).toHaveBeenLastCalledWith({ compactAt: 'off' })

    rerender({ context: { phase: 'ready', settings: { 'claude-code': { compactAt: 'off' } } } })
    expect(auto.getAttribute('aria-checked')).toBe('false')
    expect(trigger('Claude Code context').textContent).toBe('Never compacts')
    const point = slider('Claude Code compaction point')
    expect(point.getAttribute('aria-valuetext')).toBe('Never compacts on its own')
    expect(point.getAttribute('aria-disabled')).toBe('true')
    fireEvent.click(auto)
    expect(props.onContextChange).toHaveBeenLastCalledWith({})
  })

  it('never offers a point later than the engine honours', () => {
    const { props } = renderTuning({ provider: codex, models: [], access: 'full' })
    openPanel('Codex context')
    expect(screen.queryByRole('switch')).toBeNull()
    const point = slider('Codex compaction point')
    expect(point.getAttribute('aria-valuemax')).toBe('90')
    press(point, 'ArrowRight')
    press(point, 'End')
    expect(props.onContextChange).not.toHaveBeenCalled()
  })

  it('shows a single window as a fact rather than a choice', () => {
    const { props } = renderTuning({ provider: grok, models: [], access: 'full' })
    expect(trigger('Grok context').textContent).toBe('Compacts at 80%')
    const panel = openPanel('Grok context')
    expect(within(panel).queryByRole('radiogroup')).toBeNull()
    expect(within(panel).getByText('256K')).toBeTruthy()
    press(slider('Grok compaction point'), 'End')
    expect(props.onContextChange).toHaveBeenLastCalledWith({ compactAt: 99 })
  })

  it('places the point where the pointer lets go and snaps to the default', () => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      right: 200,
      top: 0,
      bottom: 32,
      width: 200,
      height: 32,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    })
    const { props } = renderTuning()
    openPanel('Claude Code context')
    const track = slider('Claude Code compaction point').parentElement!

    fireEvent.pointerDown(track, { button: 0, clientX: 100, pointerId: 1 })
    expect(slider('Claude Code compaction point').getAttribute('aria-valuenow')).toBe('50')
    fireEvent.pointerUp(track, { clientX: 100, pointerId: 1 })
    expect(props.onContextChange).toHaveBeenLastCalledWith({ compactAt: 50 })

    fireEvent.pointerDown(track, { button: 0, clientX: 186, pointerId: 1 })
    fireEvent.pointerUp(track, { clientX: 186, pointerId: 1 })
    fireEvent.pointerDown(track, { button: 0, clientX: 198, pointerId: 1 })
    fireEvent.pointerUp(track, { clientX: 198, pointerId: 1 })
    expect(props.onContextChange).toHaveBeenCalledTimes(1)
  })

  it('holds a placeholder while loading and says so when the settings cannot be read', () => {
    const { rerender } = renderTuning({ context: { phase: 'loading' } })
    const defaults = screen.getByRole('group', { name: 'Claude Code defaults' })
    expect(defaults.getAttribute('aria-busy')).toBe('true')
    expect(screen.queryByRole('button', { name: /^Claude Code context/ })).toBeNull()
    expect(defaults.querySelectorAll('.tune-skeleton')).toHaveLength(1)
    // Model and access are known locally and do not wait for the server.
    expect(trigger('Claude Code default model').textContent).toBe('Last used')

    rerender({ context: { phase: 'error', message: 'server is gone' } })
    expect(defaults.hasAttribute('aria-busy')).toBe(false)
    expect(screen.queryByRole('button', { name: /^Claude Code context/ })).toBeNull()
    expect(screen.getByText('Unavailable').getAttribute('title')).toBe('server is gone')
  })
})

const claudeRuntimes: ProviderStatus = {
  ...claude,
  capabilities: {
    ...claude.capabilities!,
    runtimes: [
      { id: 'sdk', label: 'Agent SDK', description: 'The SDK starts Claude Code' },
      { id: 'cli', label: 'claude -p', description: 'TasteCode starts claude -p itself' },
    ],
  },
}

describe('provider runtime', () => {
  it('offers the declared runtimes and keeps the default as no setting', () => {
    const onChange = vi.fn()
    const { rerender } = renderTuning({
      provider: claudeRuntimes,
      runtime: { state: { phase: 'ready', settings: {} }, onChange },
    })
    const defaults = screen.getByRole('group', { name: 'Claude Code defaults' })
    expect(
      Array.from(defaults.querySelectorAll('.set-subrow__name'), (label) => label.textContent),
    ).toEqual(['Model', 'Effort', 'Access', 'Context', 'Runtime'])
    expect(trigger('Claude Code runtime').textContent).toBe('Agent SDK')
    expect(trigger('Claude Code runtime').querySelector('[data-quiet]')).not.toBeNull()

    const menu = openPanel('Claude Code runtime', 'menu')
    const choices = within(menu).getAllByRole('menuitemradio')
    expect(
      choices.map((choice) => [choice.textContent, choice.getAttribute('aria-checked')]),
    ).toEqual([
      ['Agent SDKThe SDK starts Claude Code', 'true'],
      ['claude -pTasteCode starts claude -p itself', 'false'],
    ])
    fireEvent.click(choices[1]!)
    expect(onChange).toHaveBeenLastCalledWith('cli')

    rerender({
      runtime: { state: { phase: 'ready', settings: { 'claude-code': 'cli' } }, onChange },
    })
    expect(trigger('Claude Code runtime').textContent).toBe('claude -p')
    expect(trigger('Claude Code runtime').querySelector('[data-quiet]')).toBeNull()
    fireEvent.click(
      within(openPanel('Claude Code runtime', 'menu')).getAllByRole('menuitemradio')[0]!,
    )
    expect(onChange).toHaveBeenLastCalledWith(null)
    expect(onChange).toHaveBeenCalledTimes(2)
  })

  it('shows no runtime for a provider with one way to run, or without a choice to show', () => {
    const runtime = { state: { phase: 'ready' as const, settings: {} }, onChange: vi.fn() }
    renderTuning({ provider: claude, runtime })
    expect(screen.queryByRole('button', { name: /^Claude Code runtime/ })).toBeNull()
    cleanup()
    renderTuning({ provider: claudeRuntimes })
    expect(screen.queryByRole('button', { name: /^Claude Code runtime/ })).toBeNull()
  })

  it('holds a placeholder while loading and says so when the choice cannot be read', () => {
    const onChange = vi.fn()
    const { rerender } = renderTuning({
      provider: claudeRuntimes,
      runtime: { state: { phase: 'loading' }, onChange },
    })
    const defaults = screen.getByRole('group', { name: 'Claude Code defaults' })
    expect(screen.queryByRole('button', { name: /^Claude Code runtime/ })).toBeNull()
    expect(defaults.querySelectorAll('.tune-skeleton')).toHaveLength(1)

    rerender({ runtime: { state: { phase: 'error', message: 'unknown method' }, onChange } })
    expect(screen.getByText('Unavailable').getAttribute('title')).toBe('unknown method')
  })
})

function ConnectedRuntime(props: { transport: TestTransport }) {
  const runtimes = useProviderRuntimeSettings(props.transport, true)
  return (
    <ProviderTuning
      provider={claudeRuntimes}
      models={claudeModels}
      pinned={undefined}
      onPinnedChange={() => {}}
      access="ask"
      onAccessChange={() => {}}
      context={{ phase: 'ready', settings: {} }}
      onContextChange={() => {}}
      runtime={{
        state: runtimes.state,
        error: runtimes.errors['claude-code'],
        onChange: (runtime) => runtimes.update('claude-code', runtime),
      }}
    />
  )
}

describe('useAccountRuntimeSettings', () => {
  it('does not ask for the accounts until a provider can use them', () => {
    const transport = new TestTransport(async () => ({ accounts: [] }))
    renderHook(() => useAccountRuntimeSettings(transport, false))
    expect(transport.requests).toEqual([])
  })

  it("keeps each account's choice to itself and returns a default one to no setting", async () => {
    const saved: unknown[] = []
    const transport = new TestTransport(async (method, params) => {
      if (method === 'providers.accountRuntimeSettings') {
        return {
          accounts: [{ provider: 'claude-code', accountId: 'work', runtime: 'cli' }],
        }
      }
      if (method === 'providers.updateAccountRuntimeSetting') {
        saved.push(params)
        const { runtime } = params as { runtime: string | null }
        return {
          accounts: [
            { provider: 'claude-code', accountId: 'work', runtime: 'cli' },
            ...(runtime === null
              ? []
              : [{ provider: 'claude-code', accountId: 'personal', runtime }]),
          ],
        }
      }
      throw new Error(`unexpected ${method}`)
    })
    const { result } = renderHook(() => useAccountRuntimeSettings(transport, true))
    const ready = (accountId: string) => result.current.resolve('claude-code', accountId)
    expect(ready('work')).toEqual({ phase: 'loading' })
    await waitFor(() =>
      expect(ready('work')).toEqual({ phase: 'ready', settings: { 'claude-code': 'cli' } }),
    )
    expect(ready('personal')).toEqual({ phase: 'ready', settings: {} })

    act(() => result.current.update('claude-code', 'personal', 'cli'))
    expect(ready('personal')).toEqual({ phase: 'ready', settings: { 'claude-code': 'cli' } })
    await waitFor(() => expect(saved).toHaveLength(1))
    expect(saved[0]).toEqual({ provider: 'claude-code', accountId: 'personal', runtime: 'cli' })

    act(() => result.current.update('claude-code', 'personal', null))
    await waitFor(() => expect(saved).toHaveLength(2))
    await waitFor(() => expect(ready('personal')).toEqual({ phase: 'ready', settings: {} }))
    expect(ready('work')).toEqual({ phase: 'ready', settings: { 'claude-code': 'cli' } })
  })

  it('falls back to the saved choice and says why when the server refuses', async () => {
    const transport = new TestTransport(async (method) => {
      if (method === 'providers.accountRuntimeSettings') return { accounts: [] }
      throw new Error('This provider cannot run through "cli".')
    })
    const { result } = renderHook(() => useAccountRuntimeSettings(transport, true))
    await waitFor(() =>
      expect(result.current.resolve('claude-code', 'personal').phase).toBe('ready'),
    )
    act(() => result.current.update('claude-code', 'personal', 'cli'))
    await waitFor(() =>
      expect(result.current.errors('claude-code', 'personal')).toBe(
        'This provider cannot run through "cli".',
      ),
    )
    expect(result.current.resolve('claude-code', 'personal')).toEqual({
      phase: 'ready',
      settings: {},
    })
    expect(result.current.errors('claude-code', 'work')).toBeUndefined()
  })
})

describe('useProviderRuntimeSettings', () => {
  it('reads nothing until enabled', () => {
    const transport = new TestTransport()
    renderHook(() => useProviderRuntimeSettings(transport, false))
    expect(transport.requests).toEqual([])
  })

  it('shows a choice at once and keeps what the server saved', async () => {
    const transport = new TestTransport((method, params) => {
      if (method === 'providers.runtimeSettings') return {}
      if (method === 'providers.updateRuntimeSettings') {
        const { provider, runtime } = params as { provider: ProviderId; runtime: string | null }
        return runtime === null ? {} : { [provider]: runtime }
      }
      throw new Error(`unexpected ${method}`)
    })
    render(<ConnectedRuntime transport={transport} />)
    await waitFor(() => expect(trigger('Claude Code runtime').textContent).toBe('Agent SDK'))

    fireEvent.click(
      within(openPanel('Claude Code runtime', 'menu')).getByRole('menuitemradio', {
        name: /claude -p/,
      }),
    )
    expect(trigger('Claude Code runtime').textContent).toBe('claude -p')
    await waitFor(() =>
      expect(transport.requests).toContainEqual({
        method: 'providers.updateRuntimeSettings',
        params: { provider: 'claude-code', runtime: 'cli' },
      }),
    )
    expect(trigger('Claude Code runtime').textContent).toBe('claude -p')
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('falls back to the saved choice and says why when the server refuses', async () => {
    let reject!: (error: Error) => void
    const transport = new TestTransport((method) => {
      if (method === 'providers.runtimeSettings') return { 'claude-code': 'cli' }
      if (method === 'providers.updateRuntimeSettings') {
        return new Promise((_, rejectUpdate) => {
          reject = rejectUpdate
        })
      }
      throw new Error(`unexpected ${method}`)
    })
    render(<ConnectedRuntime transport={transport} />)
    await waitFor(() => expect(trigger('Claude Code runtime').textContent).toBe('claude -p'))

    fireEvent.click(
      within(openPanel('Claude Code runtime', 'menu')).getByRole('menuitemradio', {
        name: /Agent SDK/,
      }),
    )
    expect(trigger('Claude Code runtime').textContent).toBe('Agent SDK')
    await act(async () => reject(new Error('This provider cannot run through "sdk".')))

    expect(trigger('Claude Code runtime').textContent).toBe('claude -p')
    expect(screen.getByRole('alert').textContent).toBe(
      'Could not save the runtime. This provider cannot run through "sdk".',
    )
  })
})

function ConnectedTuning(props: { transport: TestTransport; enabled?: boolean }) {
  const context = useProviderContextSettings(props.transport, props.enabled ?? true)
  return (
    <ProviderTuning
      provider={claude}
      models={claudeModels}
      pinned={undefined}
      onPinnedChange={() => {}}
      access="ask"
      onAccessChange={() => {}}
      context={context.state}
      contextError={context.errors['claude-code']}
      onContextChange={(settings) => context.update('claude-code', settings)}
    />
  )
}

describe('useProviderContextSettings', () => {
  it('reads nothing until enabled', () => {
    const transport = new TestTransport()
    render(<ConnectedTuning transport={transport} enabled={false} />)
    expect(transport.requests).toEqual([])
  })

  it('shows an edit at once and keeps what the server saved', async () => {
    const transport = new TestTransport((method, params) => {
      if (method === 'providers.contextSettings') return {}
      if (method === 'providers.updateContextSettings') {
        const { provider, settings } = params as { provider: ProviderId; settings: object }
        return { [provider]: settings }
      }
      throw new Error(`unexpected ${method}`)
    })
    render(<ConnectedTuning transport={transport} />)
    await waitFor(() => expect(trigger('Claude Code context').hasAttribute('disabled')).toBe(false))
    openPanel('Claude Code context')
    const auto = screen.getByRole('switch', { name: 'Compact Claude Code chats automatically' })

    fireEvent.click(auto)
    expect(auto.getAttribute('aria-checked')).toBe('false')
    await waitFor(() =>
      expect(transport.requests).toContainEqual({
        method: 'providers.updateContextSettings',
        params: { provider: 'claude-code', settings: { compactAt: 'off' } },
      }),
    )
    expect(auto.getAttribute('aria-checked')).toBe('false')
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('falls back to the saved state and says why when the server refuses', async () => {
    let reject!: (error: Error) => void
    const transport = new TestTransport((method) => {
      if (method === 'providers.contextSettings') return { 'claude-code': { compactAt: 60 } }
      if (method === 'providers.updateContextSettings') {
        return new Promise((_, rejectUpdate) => {
          reject = rejectUpdate
        })
      }
      throw new Error(`unexpected ${method}`)
    })
    render(<ConnectedTuning transport={transport} />)
    await waitFor(() => expect(trigger('Claude Code context').textContent).toBe('Compacts at 60%'))
    openPanel('Claude Code context')
    const point = slider('Claude Code compaction point')
    expect(point.getAttribute('aria-valuenow')).toBe('60')

    fireEvent.click(screen.getByRole('switch', { name: 'Compact Claude Code chats automatically' }))
    expect(point.getAttribute('aria-valuetext')).toBe('Never compacts on its own')
    await act(async () =>
      reject(new Error('This provider cannot switch automatic compaction off.')),
    )

    expect(point.getAttribute('aria-valuenow')).toBe('60')
    expect(screen.getByRole('alert').textContent).toBe(
      'Could not save the context setting. This provider cannot switch automatic compaction off.',
    )
  })

  it('reports a refused save even while another provider is saving', async () => {
    const settle = new Map<ProviderId, { resolve: (map: object) => void; reject: () => void }>()
    const transport = new TestTransport((method, params) => {
      if (method === 'providers.contextSettings') return { 'claude-code': { compactAt: 60 } }
      if (method === 'providers.updateContextSettings') {
        return new Promise((resolve, reject) =>
          settle.set((params as { provider: ProviderId }).provider, {
            resolve,
            reject: () => reject(new Error('Refused.')),
          }),
        )
      }
      throw new Error(`unexpected ${method}`)
    })
    const { result } = renderHook(() => useProviderContextSettings(transport, true))
    await waitFor(() => expect(result.current.state.phase).toBe('ready'))

    act(() => result.current.update('claude-code', { compactAt: 'off' }))
    act(() => result.current.update('codex', { compactAt: 50 }))
    await act(async () => settle.get('claude-code')?.reject())

    expect(result.current.errors['claude-code']).toBe('Refused.')
    expect(result.current.state).toEqual({
      phase: 'ready',
      settings: { 'claude-code': { compactAt: 60 }, codex: { compactAt: 50 } },
    })
    await act(async () =>
      settle.get('codex')?.resolve({ 'claude-code': { compactAt: 60 }, codex: { compactAt: 50 } }),
    )
    expect(result.current.errors['claude-code']).toBe('Refused.')
    expect(result.current.state).toEqual({
      phase: 'ready',
      settings: { 'claude-code': { compactAt: 60 }, codex: { compactAt: 50 } },
    })
  })
})

describe('opening the providers page again', () => {
  /** Answers each settings read only when the test says so. */
  function heldReads(answers: Record<string, unknown>) {
    const held: Array<() => void> = []
    const transport = new TestTransport(
      (method, params) =>
        new Promise((resolve) => {
          if (method === 'providers.updateContextSettings') {
            const { provider, settings } = params as { provider: ProviderId; settings: object }
            resolve({ [provider]: settings })
            return
          }
          if (!(method in answers)) throw new Error(`unexpected ${method}`)
          held.push(() => resolve(answers[method]))
        }),
    )
    const reads = (method: string) =>
      transport.requests.filter((request) => request.method === method).length
    return { transport, held, answers, reads }
  }

  it('opens on the settings the last visit read and reads them again behind them', async () => {
    const { transport, held, answers, reads } = heldReads({
      'providers.contextSettings': { 'claude-code': { compactAt: 60 } },
      'providers.runtimeSettings': { 'claude-code': 'cli' },
    })
    const first = render(<ConnectedTuning transport={transport} />)
    // The first visit has nothing to show yet.
    expect(screen.queryByRole('button', { name: /^Claude Code context: / })).toBeNull()
    await act(async () => held.shift()?.())
    expect(trigger('Claude Code context').textContent).toBe('Compacts at 60%')
    first.unmount()

    answers['providers.contextSettings'] = { 'claude-code': { compactAt: 50 } }
    const second = render(<ConnectedTuning transport={transport} />)
    // The second visit shows the last answer in its first render, with none in yet.
    expect(trigger('Claude Code context').textContent).toBe('Compacts at 60%')
    expect(reads('providers.contextSettings')).toBe(2)
    await act(async () => held.shift()?.())
    expect(trigger('Claude Code context').textContent).toBe('Compacts at 50%')
    second.unmount()

    const runtime = render(<ConnectedRuntime transport={transport} />)
    await act(async () => held.shift()?.())
    expect(trigger('Claude Code runtime').textContent).toBe('claude -p')
    runtime.unmount()
    render(<ConnectedRuntime transport={transport} />)
    expect(trigger('Claude Code runtime').textContent).toBe('claude -p')
    expect(reads('providers.runtimeSettings')).toBe(2)
  })

  it('keeps an edit made on the last answer when the read behind it returns later', async () => {
    const { transport, held } = heldReads({
      'providers.contextSettings': { 'claude-code': { compactAt: 60 } },
    })
    const first = renderHook(() => useProviderContextSettings(transport, true))
    await act(async () => held.shift()?.())
    first.unmount()

    const { result } = renderHook(() => useProviderContextSettings(transport, true))
    expect(result.current.state).toEqual({
      phase: 'ready',
      settings: { 'claude-code': { compactAt: 60 } },
    })
    await act(async () => result.current.update('claude-code', { compactAt: 'off' }))
    // The read that started before the edit answers with the old value.
    await act(async () => held.shift()?.())
    expect(result.current.state).toEqual({
      phase: 'ready',
      settings: { 'claude-code': { compactAt: 'off' } },
    })

    // The next visit opens on the saved edit, not on the older read.
    const next = renderHook(() => useProviderContextSettings(transport, true))
    expect(next.result.current.state).toEqual({
      phase: 'ready',
      settings: { 'claude-code': { compactAt: 'off' } },
    })
  })

  it('keeps showing the last answer when the read behind it fails', async () => {
    let fail = false
    const transport = new TestTransport((method) => {
      if (method !== 'providers.accountContextSettings') throw new Error(`unexpected ${method}`)
      if (fail) throw new Error('offline')
      return { accounts: [] }
    })
    const first = renderHook(() => useAccountContextSettings(transport, true))
    await waitFor(() => expect(first.result.current.state.phase).toBe('ready'))
    first.unmount()

    fail = true
    const { result } = renderHook(() => useAccountContextSettings(transport, true))
    expect(result.current.state).toEqual({ phase: 'ready', accounts: [] })
    await act(async () => undefined)
    expect(transport.requests).toHaveLength(2)
    expect(result.current.state).toEqual({ phase: 'ready', accounts: [] })
  })
})
