// @vitest-environment happy-dom
import type { ScheduledChat, ScheduleDraft, SchedulesState } from '@yolren/contracts'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fieldIn } from './Form.test-support'

const fake = vi.hoisted(() => ({
  schedules: undefined as unknown,
  only: undefined as string | undefined,
  saved: [] as unknown[],
  shownAll: 0,
  reads: 0,
  asked: [] as unknown[],
  copied: [] as string[],
  /** How the chats of the list stand. */
  chats: {} as Record<string, string>,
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
    continueRun: (id: string) => fake.asked.push(['continue', id]),
    endRun: (id: string) => fake.asked.push(['end', id]),
    askWebhook: (id: string, renew = false) => fake.asked.push(['webhook', id, renew]),
  }
})
vi.mock('../chat/store', async (real) => ({
  ...(await real<typeof import('../chat/store')>()),
  useSummary: (id: string | null) =>
    id !== null && fake.chats[id] ? { id, state: fake.chats[id] } : null,
}))
vi.mock('../clipboard', () => ({
  copyText: async (words: string) => void fake.copied.push(words),
}))

vi.mock('../agents', () => ({
  useNow: () => 0,
  useAgents: () => {},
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
    provider: { id: 'codex', name: 'Codex', logo: '', models: [] },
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
HTMLElement.prototype.showPopover ??= () => {}
HTMLElement.prototype.hidePopover ??= () => {}

// The menus glide their highlight, which the test page can't.
Element.prototype.animate ??= (() => ({ cancel: () => {}, finished: Promise.resolve() })) as never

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
/** Opens a row's menu and picks from it. */
const choose = async (row: string, option: string) => {
  await act(async () => el.querySelector<HTMLElement>(`form [aria-label^="${row}: "]`)!.click())
  await act(async () =>
    [...document.querySelectorAll<HTMLElement>('[role="option"]')]
      .find((one) => one.textContent?.startsWith(option))!
      .click(),
  )
  // The menu fades before the next one can be told from it.
  await act(async () => await new Promise((resolve) => setTimeout(resolve, 130)))
}
const text = () => el.textContent ?? ''

beforeEach(() => {
  Object.assign(fake, {
    schedules: state([schedule()]),
    only: undefined,
    saved: [],
    shownAll: 0,
    reads: 0,
    asked: [],
    copied: [],
    runnable: new Set(['codex:gpt-5.5']),
  })
  el = document.createElement('div')
  // The designer's menus open inside the app's root.
  el.className = 'nd'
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

  it('puts the next one first, and moves no row while the pointer is at them', async () => {
    const names = () => [...el.querySelectorAll('.yl-set__name')].map((one) => one.textContent)
    const [soon, late] = [
      schedule({ id: 'soon', name: 'Soon', next: 100 }),
      schedule({ id: 'late', name: 'Late', next: 200 }),
    ]
    const point = (type: string) =>
      act(async () => {
        el.querySelector('.yl-set__card')!.dispatchEvent(
          new PointerEvent(type, { bubbles: true, relatedTarget: document.body }),
        )
      })
    fake.schedules = state([late, soon])
    await draw()
    expect(names()).toEqual(['Soon', 'Late'])
    await point('pointermove')
    fake.schedules = state([late, { ...soon, paused: true }])
    await draw()
    expect(names()).toEqual(['Soon', 'Late'])
    await point('pointerout')
    expect(names()).toEqual(['Late', 'Soon'])
  })

  it('has a full dot only for those that run again', async () => {
    const once = { kind: 'once', date: '2026-12-22', time: '09:00' } as const
    const { next: _none, ...done } = schedule({ id: 'done', name: 'Done one', when: once })
    fake.schedules = state([schedule(), done, schedule({ id: 'p', name: 'Paused', paused: true })])
    await draw()
    const dots = [...el.querySelectorAll('.yl-set__status')]
    expect(dots.map((one) => one.getAttribute('data-status'))).toEqual(['connected', null, null])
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
    const project = () => el.querySelector<HTMLElement>('form [aria-label^="Project: "]')!
    expect(project().textContent).toBe('old (removed)')
    await act(async () =>
      el
        .querySelector<HTMLFormElement>('form')!
        .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })),
    )
    expect((fake.saved as ScheduleDraft[])[0]?.cwd).toBe('C:\\work\\old')
    // Another project chosen: the removed one isn't offered any more.
    const choices = () => [...document.querySelectorAll<HTMLElement>('[role="option"]')]
    await act(async () => project().click())
    expect(choices().map((one) => one.textContent)).toEqual(['old (removed)', 'site', 'api'])
    await act(async () => choices()[2]!.click())
    expect(project().textContent).toBe('api')
    await act(async () => project().click())
    expect(choices().map((one) => one.textContent)).toEqual(['site', 'api'])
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
    const prompt = form.querySelector('textarea')!
    const set = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(prompt), 'value')!.set!
    await act(async () => {
      set.call(prompt, 'Run the tests.')
      prompt.dispatchEvent(new Event('input', { bubbles: true }))
    })
    const add = () => form.querySelector<HTMLElement>('[type="submit"]')!
    const allow = () => form.querySelector<HTMLElement>('[role="switch"]')!
    expect(add().hasAttribute('disabled')).toBe(false)
    await choose('Mode', 'Full access')
    expect(add().hasAttribute('disabled')).toBe(true)
    await act(async () => allow().click())
    expect(add().hasAttribute('disabled')).toBe(false)
    // Away and back: the earlier yes does not count.
    await choose('Mode', 'Ask first')
    await choose('Mode', 'Full access')
    expect(add().hasAttribute('disabled')).toBe(true)
    expect(allow().getAttribute('aria-checked')).toBe('false')
  })

  it('closes the form with Escape, not the whole of Settings', async () => {
    await draw()
    expect(closeInnermost()).toBe(false)
    await act(async () => button('New schedule').click())
    expect(el.querySelector('form')).not.toBeNull()
    await act(async () => expect(closeInnermost()).toBe(true))
    // Still drawn while its place closes (Fold.tsx), and out of reach.
    expect(el.querySelector('form')!.closest('[inert]')).not.toBeNull()
    expect(closeInnermost()).toBe(false)
    await act(async () => await new Promise((resolve) => setTimeout(resolve, 260)))
    expect(el.querySelector('form')).toBeNull()
  })

  it('closes the form of a schedule that is removed meanwhile', async () => {
    await draw()
    await act(async () => button('Nightly').click())
    await act(async () => button('Edit').click())
    expect(el.querySelector('form')).not.toBeNull()
    fake.schedules = state([])
    await draw()
    // It folds away as it does when it is closed, out of reach meanwhile.
    expect(el.querySelector('form')!.closest('[inert]')).not.toBeNull()
    expect(closeInnermost()).toBe(false)
    await act(async () => await new Promise((resolve) => setTimeout(resolve, 260)))
    expect(el.querySelector('form')).toBeNull()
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

  const submit = () =>
    act(async () =>
      el
        .querySelector<HTMLFormElement>('form')!
        .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })),
    )
  const typeInto = async (input: HTMLInputElement | HTMLTextAreaElement, value: string) => {
    const set = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), 'value')!.set!
    await act(async () => {
      set.call(input, value)
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
  }

  it('says in the form that was refused why, and not in the next one', async () => {
    const refuse = async () => {
      await act(async () => button('New schedule').click())
      const form = el.querySelector('form')!
      await typeInto(form.querySelector('textarea')!, 'Run the tests.')
      await submit()
      // The server's answer, which stays with the schedules until something else is saved.
      fake.schedules = {
        ...state([schedule()]),
        failed: { action: 'save', error: 'That time is over.' },
      }
      await draw()
    }
    await draw()
    await refuse()
    expect(text()).toContain('That time is over.')
    expect(el.querySelector('form [type="submit"]')!.hasAttribute('disabled')).toBe(false)
    // Put right, the form does not go on saying what was wrong with the last one.
    await typeInto(el.querySelector('form textarea')!, 'Run all the tests.')
    await act(async () => await new Promise((resolve) => setTimeout(resolve, 260)))
    expect(text()).not.toContain('That time is over.')
    await submit()
    await draw()
    await act(async () => void closeInnermost())
    await act(async () => await new Promise((resolve) => setTimeout(resolve, 260)))
    await act(async () => button('New schedule').click())
    expect(el.querySelector('form')).not.toBeNull()
    expect(text()).not.toContain('That time is over.')
  })

  it('adds, changes and removes the steps of a run', async () => {
    fake.schedules = state([
      schedule({
        steps: [
          { name: 'Fix', prompt: 'Fix it.', agent: 'cursor', model: 'sonnet-4' },
          { name: 'Ship', prompt: 'Push it.', ask: true },
        ],
      }),
    ])
    await draw()
    expect([...el.querySelectorAll('.f-sched-steps > li')].map((one) => one.textContent)).toEqual([
      'Run the tests.',
      'Fix it.In a new chat with sonnet-4 · Cursor',
      'Push it.Asks you first',
    ])
    await act(async () => button('Edit').click())
    const step = (number: number) =>
      el.querySelector<HTMLElement>(`[role="group"][aria-label="Step ${number}"]`)!
    expect(step(2).textContent).toContain('In a new chat with sonnet-4 · Cursor')
    expect(step(3).textContent).toContain('In the same chat')
    expect(step(3).textContent).toContain('Asks me first')

    // Its own words are the first of the steps.
    const numbers = () =>
      [...el.querySelectorAll('form .f-form__number')].map((one) => one.textContent)
    expect(numbers()).toEqual(['1', '2', '3'])

    await act(async () => button('Add a step').click())
    // A step without words can't be saved.
    expect(button('Save').hasAttribute('disabled')).toBe(true)
    await typeInto(step(4).querySelector('textarea')!, 'Write it up.')
    expect(button('Save').hasAttribute('disabled')).toBe(false)
    await act(async () =>
      step(3).querySelector<HTMLElement>('[aria-label="Remove step 3"]')!.click(),
    )
    await submit()
    expect((fake.saved as ScheduleDraft[])[0]?.steps).toEqual([
      { name: 'Fix', prompt: 'Fix it.', agent: 'cursor', model: 'sonnet-4' },
      // It is called by its words, as the schedule itself is.
      { name: 'Write it up', prompt: 'Write it up.' },
    ])
  })

  it('names a new one by its words, and runs it on the days that were picked', async () => {
    await draw()
    await act(async () => button('New schedule').click())
    await typeInto(el.querySelector('form textarea')!, 'Update the packages. Then run the tests.')
    await choose('Repeat', 'Some days')
    await act(async () => el.querySelector<HTMLElement>('form [aria-label="Mon"]')!.click())
    await submit()
    expect((fake.saved as ScheduleDraft[])[0]).toMatchObject({
      name: 'Update the packages',
      prompt: 'Update the packages. Then run the tests.',
      when: { kind: 'weekdays', days: [2, 3, 4, 5], time: '09:00' },
    })
  })

  it('takes no name or prompt that is longer than the server keeps, and says why', async () => {
    await draw()
    await act(async () => button('New schedule').click())
    expect(fieldIn(el, 'Name').maxLength).toBe(120)
    const words = el.querySelector<HTMLTextAreaElement>('form textarea')!
    await typeInto(words, 'word '.repeat(4_001))
    expect(el.querySelector('form [role="alert"]')?.textContent).toBe(
      'A prompt can have at most 20,000 letters.',
    )
    await submit()
    expect(fake.saved).toEqual([])
    await typeInto(words, 'word '.repeat(4_000))
    await submit()
    expect(fake.saved).toHaveLength(1)
  })

  it('says in one sentence when, where and with what it runs, and what it is asked', async () => {
    await draw()
    expect(el.querySelector('.f-sched-says')!.textContent).toMatch(
      /^Every day at .+ in site, with GPT-5\.5 · Codex\. Ask first\.$/,
    )
    expect(el.querySelector('.f-sched-words')!.textContent).toBe('Run the tests.')
  })

  // It came at the end of the list, far from the one it was about.
  it('changes one where it stands, and gives the keyboard back to its row', async () => {
    fake.schedules = state([schedule(), schedule({ id: 's2', name: 'API checks' })])
    await draw()
    await act(async () => button('Nightly').click())
    await act(async () => button('Edit').click())
    const [first, second] = [...el.querySelectorAll('.yl-set__card > *')]
    expect(first!.querySelector('form')).not.toBeNull()
    expect(second!.querySelector('form')).toBeNull()
    expect(button('New schedule').closest('[inert]')).toBeNull()
    await act(async () => await new Promise((resolve) => setTimeout(resolve, 260)))
    // The row is gone meanwhile, and there again once the form is.
    expect(first!.querySelector('.yl-set__row')).toBeNull()
    await act(async () => button('Cancel').click())
    expect(first!.querySelector('form')!.closest('[inert]')).not.toBeNull()
    expect(document.activeElement).toBe(first!.querySelector('.yl-set__row'))
  })

  it('says where a run stands, and takes it on or ends it', async () => {
    const progress = { step: 3, of: 3, chat: 't1' }
    fake.schedules = state([schedule({ progress: { ...progress, state: 'asking' } })])
    await draw()
    expect(text()).toContain('Needs you')
    expect(text()).toContain('Waits for you before step 3 of 3')
    // In the colour of what waits for you, as in every other list.
    const high = () => document.querySelector('.yl-set__state')!.hasAttribute('data-high')
    expect(high()).toBe(true)
    await act(async () => button('Go on').click())
    fake.schedules = state([
      schedule({ progress: { ...progress, state: 'stopped', detail: 'step 3 of 3 failed: no' } }),
    ])
    await draw()
    expect(text()).toContain('step 3 of 3 failed: no')
    await act(async () => button('Try again').click())
    await act(async () => button('End run').click())
    expect(fake.asked).toEqual([
      ['continue', 's1'],
      ['continue', 's1'],
      ['end', 's1'],
    ])
    fake.schedules = state([schedule({ progress: { ...progress, state: 'running' } })])
    await draw()
    expect(text()).toContain('Working on step 3 of 3')
    expect(high()).toBe(false)
    expect(button('Go on')).toBeUndefined()
  })

  it('says on a closed row that a run stopped, or that its one time was missed', async () => {
    const once = { kind: 'once', date: '2026-12-20', time: '10:00' } as const
    const ran = { outcome: 'started', due: 1, at: 1, chat: 'c1' } as const
    const missed = { outcome: 'skipped', due: 1, at: 1, reason: 'late' } as const
    const over = (extra: Partial<ScheduledChat>) => {
      const { next: _, ...rest } = schedule({ when: once, ...extra })
      return rest
    }
    fake.schedules = state([
      schedule({ id: 'a', progress: { step: 2, of: 3, state: 'stopped', chat: 'c1' } }),
      over({ id: 'b', last: missed }),
      over({ id: 'c', last: ran }),
    ])
    await draw()
    expect([...el.querySelectorAll('.yl-set__state')].map((one) => one.textContent)).toEqual([
      'Stopped',
      'Didn’t run',
      'Done',
    ])
    // Nothing more comes of the two, so only the first can be paused.
    const words = [...el.querySelectorAll('button')].map((one) => one.textContent)
    expect(words.filter((one) => one === 'Pause')).toHaveLength(1)
  })

  it('never says Done of a run that is still going on', async () => {
    const running = { step: 2, of: 3, state: 'running', chat: 'c1' } as const
    const last = { outcome: 'started', due: 1, at: 1, chat: 'c1' } as const
    const once = { kind: 'once', date: '2026-12-20', time: '10:00' } as const
    const { next: _, ...rest } = schedule({ last, progress: running })
    fake.schedules = state([
      { ...rest, id: 'a', when: once },
      { ...rest, id: 'b', when: { kind: 'webhook' } },
      // Of one that comes again, when that is stays the news.
      schedule({ id: 'c', last, progress: running }),
    ])
    await draw()
    const states = [...el.querySelectorAll('.yl-set__state')].map((one) => one.textContent)
    expect(states.slice(0, 2)).toEqual(['Running', 'Running'])
    expect(states[2]).toMatch(/^Next /)
    expect(el.querySelectorAll('[data-status=connected]')).toHaveLength(3)
  })

  it('says Running of one without steps for as long as the chat it started works', async () => {
    const last = { outcome: 'started', due: 1, at: 1, chat: 'c1' } as const
    const { next: _, ...rest } = schedule({ last })
    const when = { kind: 'once', date: '2026-12-20', time: '10:00' } as const
    const says = () => [
      el.querySelector('.yl-set__state')!.textContent,
      el.querySelectorAll('[data-status=connected]').length,
    ]
    const chats = async (now: string) => {
      fake.chats = { c1: now }
      fake.schedules = state([{ ...rest, when }])
      await draw()
      return says()
    }
    expect(await chats('running')).toEqual(['Running', 1])
    expect(await chats('waiting')).toEqual(['Needs you', 1])
    expect(await chats('idle')).toEqual(['Done', 0])
    // Its run has ended, and the person asks something else there: that is not the schedule's.
    rest.last = { ...last, over: true }
    expect(await chats('running')).toEqual(['Done', 0])
    expect(await chats('waiting')).toEqual(['Done', 0])
  })

  it('shows a webhook’s address only when asked, and takes no time for one', async () => {
    const hooked = schedule({ when: { kind: 'webhook' } })
    delete hooked.next
    fake.schedules = state([hooked])
    await draw()
    expect(text()).toContain('When a program starts it')
    await act(async () => button('Show address').click())
    expect(fake.asked).toEqual([['webhook', 's1', false]])
    const url = 'http://127.0.0.1:4311/hooks/s1/secret'
    fake.schedules = { ...state([hooked]), webhook: { id: 's1', url } }
    await draw()
    expect(text()).toContain(url)
    await act(async () => button('Copy').click())
    expect(fake.copied).toEqual([url])
    expect(button('Copied')).toBeDefined()
    await act(async () => button('New address').click())
    expect(fake.asked.at(-1)).toEqual(['webhook', 's1', true])

    await act(async () => button('Edit').click())
    expect(el.querySelector('form [aria-label="Mode: Ask first"]')).not.toBeNull()
    expect(el.querySelector('form [aria-label="Time"]')).toBeNull()
    await submit()
    expect((fake.saved as ScheduleDraft[])[0]?.when).toEqual({ kind: 'webhook' })
  })
})
