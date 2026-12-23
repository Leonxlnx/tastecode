// @vitest-environment happy-dom
import type { ScheduledChat, ScheduleDraft, SchedulesState } from '@yolren/contracts'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const fake = vi.hoisted(() => ({
  schedules: undefined as unknown,
  only: undefined as string | undefined,
  saved: [] as unknown[],
  shownAll: 0,
  reads: 0,
  /** Keys the picker lists and that can run now. */
  runnable: new Set<string>(['codex:gpt-5.5']),
}))

vi.mock('../features/schedules/schedules', async (real) => {
  const actual = await real<typeof import('../features/schedules/schedules')>()
  return {
    ...actual,
    useSchedules: () => fake.schedules,
    useSchedulesProject: () => fake.only,
    saveSchedule: (draft: unknown) => fake.saved.push(draft),
    showAllSchedules: () => (fake.shownAll += 1),
    readSchedules: () => (fake.reads += 1),
  }
})

vi.mock('../agents', () => ({
  useNow: () => 0,
  agentsNow: () => ({
    known: true,
    complete: true,
    agents: [
      { id: 'codex', name: 'Codex' },
      { id: 'cursor', name: 'Cursor' },
    ],
  }),
}))

vi.mock('../models', async (real) => {
  const actual = await real<typeof import('../models')>()
  const codex = {
    id: 'codex:gpt-5.5',
    model: 'gpt-5.5',
    name: 'GPT-5.5',
    efforts: [],
    provider: { id: 'codex', name: 'Codex', models: [] },
  }
  return {
    ...actual,
    defaultModel: () => 'codex:gpt-5.5',
    // As the real one does: a key it doesn't list gets the default model.
    modelById: () => codex,
  }
})

vi.mock('../chat/outgoing', () => ({
  runs: (key: string) => {
    if (!fake.runnable.has(key)) return null
    const at = key.lastIndexOf(':')
    return { agent: key.slice(0, at), model: key.slice(at + 1) }
  },
  newSetup: () => ({ agent: 'codex', model: 'gpt-5.5', effort: 'medium', mode: 'ask' }),
}))

vi.mock('../workspace', () => ({
  useWorkspace: () => ({ opened: [] }),
  allProjects: () => [
    { id: '/w/site', name: 'site' },
    { id: '/w/api', name: 'api' },
  ],
}))

vi.mock('../ModelPicker', () => ({ ModelPicker: () => null }))
// The spinner paints in a worker, which the test page has none of.
vi.mock('../running', () => ({ drawRunning: () => () => {} }))

const { Schedules } = await import('./Schedules')
const { closeInnermost } = await import('./escape')

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const schedule = (extra: Partial<ScheduledChat> = {}): ScheduledChat => ({
  id: 's1',
  name: 'Nightly',
  prompt: 'Run the tests.',
  cwd: '/w/site',
  agent: 'codex',
  model: 'gpt-5.5',
  mode: 'ask',
  when: { kind: 'daily', time: '09:00' },
  paused: false,
  created: 1,
  next: Date.UTC(2026, 11, 19, 8),
  ...extra,
})

const state = (list: ScheduledChat[]): SchedulesState => ({ known: true, available: true, list })

let root: Root
let el: HTMLElement
const draw = async () => {
  await act(async () => root.render(<Schedules />))
}
const button = (label: string) =>
  [...el.querySelectorAll('button')].find((one) => one.textContent?.trim().startsWith(label))!
const radio = (label: string) =>
  [...el.querySelectorAll<HTMLElement>('[role="radio"]')].find((one) => one.textContent === label)!
const text = () => el.textContent ?? ''

beforeEach(() => {
  Object.assign(fake, {
    schedules: state([schedule()]),
    only: undefined,
    saved: [],
    shownAll: 0,
    reads: 0,
    runnable: new Set(['codex:gpt-5.5']),
  })
  el = document.createElement('div')
  document.body.append(el)
  root = createRoot(el)
})

afterEach(() => {
  act(() => root.unmount())
  el.remove()
})

describe('Settings › Schedules', () => {
  it('says that the schedules could not be read, and reads them again when asked', async () => {
    fake.schedules = {
      known: false,
      available: true,
      list: [],
      failed: { action: 'read', error: 'The server is busy.' },
    } satisfies SchedulesState
    await draw()
    expect(text()).toContain('could not be read. The server is busy.')
    expect(text()).not.toContain('Looking for schedules')
    await act(async () => button('Try again').click())
    expect(fake.reads).toBe(1)
  })

  it('names a listed model by its name and its agent', async () => {
    await draw()
    expect(text()).toContain('GPT-5.5 · Codex')
  })

  it('names a model the picker does not list by its own id, not the default model', async () => {
    fake.schedules = state([schedule({ agent: 'cursor', model: 'sonnet-4' })])
    await draw()
    expect(text()).toContain('sonnet-4 · Cursor')
    expect(text()).not.toContain('GPT-5.5')
  })

  it('keeps an edited schedule on its own agent when that agent cannot run now', async () => {
    fake.schedules = state([schedule({ agent: 'cursor', model: 'sonnet-4' })])
    await draw()
    await act(async () => button('Edit').click())
    await act(async () =>
      el
        .querySelector<HTMLFormElement>('form')!
        .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })),
    )
    const [draft] = fake.saved as ScheduleDraft[]
    expect(draft).toMatchObject({ id: 's1', setup: { agent: 'cursor', model: 'sonnet-4' } })
  })

  // The list showed its first project while the removed one was saved.
  it('shows the project a schedule has when that one was removed, and keeps it', async () => {
    fake.schedules = state([schedule({ cwd: 'C:\\work\\old' })])
    await draw()
    await act(async () => button('Edit').click())
    const list = el.querySelector<HTMLSelectElement>('form select')!
    expect(list.value).toBe('C:\\work\\old')
    expect(list.selectedOptions[0]?.textContent).toBe('old (removed)')
    await act(async () =>
      el
        .querySelector<HTMLFormElement>('form')!
        .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })),
    )
    expect((fake.saved as ScheduleDraft[])[0]?.cwd).toBe('C:\\work\\old')
    // Another project chosen: the removed one isn't offered any more.
    await act(async () => {
      const set = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!
      set.call(list, '/w/api')
      list.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect([...list.options].map((one) => one.textContent)).toEqual(['site', 'api'])
  })

  it('leaves the model alone when only the name changed, listed or not', async () => {
    // The picker takes a model no agent lists any more for the default one, which can run.
    fake.schedules = state([schedule({ agent: 'cursor', model: 'sonnet-3' })])
    fake.runnable = new Set(['codex:gpt-5.5', 'cursor:sonnet-3'])
    await draw()
    await act(async () => button('Edit').click())
    await act(async () =>
      el
        .querySelector<HTMLFormElement>('form')!
        .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })),
    )
    const [draft] = fake.saved as ScheduleDraft[]
    expect(draft?.setup).toMatchObject({ agent: 'cursor', model: 'sonnet-3', mode: 'ask' })
  })

  it('asks for full access again whenever it is chosen again', async () => {
    await draw()
    await act(async () => button('New schedule').click())
    const form = el.querySelector('form')!
    const field = (label: string) =>
      [...form.querySelectorAll('label')]
        .find((one) => one.textContent?.startsWith(label))!
        .querySelector<HTMLInputElement | HTMLTextAreaElement>('input, textarea')!
    const type = async (input: HTMLInputElement | HTMLTextAreaElement, value: string) => {
      const set = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), 'value')!.set!
      await act(async () => {
        set.call(input, value)
        input.dispatchEvent(new Event('input', { bubbles: true }))
      })
    }
    await type(field('Name'), 'Nightly')
    await type(field('Prompt'), 'Run the tests.')
    const add = () => button('Add')
    expect(add().hasAttribute('disabled')).toBe(false)
    await act(async () => radio('Full access').click())
    expect(add().hasAttribute('disabled')).toBe(true)
    await act(async () => form.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click())
    expect(add().hasAttribute('disabled')).toBe(false)
    // Away and back: the earlier yes does not count.
    await act(async () => radio('Ask first').click())
    await act(async () => radio('Full access').click())
    expect(add().hasAttribute('disabled')).toBe(true)
    expect(form.querySelector<HTMLInputElement>('input[type="checkbox"]')!.checked).toBe(false)
  })

  it('closes the form with Escape, not the whole of Settings', async () => {
    await draw()
    expect(closeInnermost()).toBe(false)
    await act(async () => button('New schedule').click())
    expect(el.querySelector('form')).not.toBeNull()
    await act(async () => expect(closeInnermost()).toBe(true))
    expect(el.querySelector('form')).toBeNull()
    expect(closeInnermost()).toBe(false)
  })

  it('shows one project’s schedules alone when its menu opened Schedules', async () => {
    fake.schedules = state([schedule(), schedule({ id: 's2', name: 'API checks', cwd: '/w/api' })])
    fake.only = '/w/api'
    await draw()
    expect(text()).toContain('Only api’s schedules.')
    expect(text()).toContain('API checks')
    expect(text()).not.toContain('Nightly')
    await act(async () => button('Show all').click())
    expect(fake.shownAll).toBe(1)
  })
})
