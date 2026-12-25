// @vitest-environment happy-dom
import type { FleetAction } from '@harness/contracts'
import type { Agent, ChatSummary } from '@yolren/contracts'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BASE, fleet, laptop } from './Workflow.test-support'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const proto = HTMLElement.prototype as unknown as Record<string, unknown>
proto['getAnimations'] ??= () => []
proto['animate'] ??= () => ({ finished: Promise.resolve(), cancel: () => {}, finish: () => {} })

const world = vi.hoisted(() => ({
  state: null as unknown,
  asked: [] as unknown[],
  sent: [] as { type: string }[],
  heard: new Set<(message: unknown) => void>(),
}))
vi.mock('./store', () => ({
  useFleet: () => world.state,
  fleetAction: async (action: { op: string }) => {
    world.asked.push(action)
    return {
      state: world.state,
      ...(action.op === 'scan'
        ? { scan: { base: BASE, tracked: ['a.ts'], untracked: ['b.ts'], excluded: [] } }
        : {}),
    }
  },
}))
vi.mock('../../host', async (original) => ({
  ...(await original<typeof import('../../host')>()),
  host: {
    available: true,
    engine: true,
    demo: false,
    send: (message: { type: string }) => world.sent.push(message),
    on: (listener: (message: unknown) => void) => {
      world.heard.add(listener)
      return () => world.heard.delete(listener)
    },
  },
  readGit: async (path: string) => ({ path, display: path, branch: 'main', branches: ['main'] }),
  readChanges: async () => ({ repo: true, root: '/w/shop', branch: 'main', files: [] }),
  request: () => new Promise(() => {}),
}))
vi.mock('../../running', () => ({ drawRunning: () => () => {} }))
vi.mock('../../Tip', () => ({ Tip: () => null }))

localStorage.setItem(
  'yolren.projects',
  JSON.stringify([
    {
      id: '/w/shop',
      name: 'shop',
      path: '/w/shop',
      main: 'main',
      branches: ['main'],
      opened: true,
    },
  ]),
)
const { Composer } = await import('../../Composer')

const claude = {
  id: 'claude',
  name: 'Claude Code',
  installed: true,
  active: 'default',
  chosen: 'default',
  accounts: [{ id: 'default', builtIn: true, signedIn: true, limits: [], standing: 'ready' }],
  models: [{ id: 'opus', name: 'Opus', default: true, efforts: ['high'] }],
} as Agent
const chat = {
  id: 'ui-1',
  title: 'Cart',
  cwd: '/w/shop',
  agent: 'claude',
  state: 'idle',
} as unknown as ChatSummary

let root: Root
let page: HTMLElement
const draw = async (props: Parameters<typeof Composer>[0] = {}) => {
  await act(async () => root.render(<Composer {...props} />))
  await act(async () => {
    for (const listener of world.heard)
      listener({ type: 'agents.state', complete: true, agents: [claude] })
  })
}
const chip = () => page.querySelector<HTMLElement>('[title^="Run checks on"]')
const sheet = () => document.querySelector<HTMLElement>('[role=dialog][aria-label="Run checks"]')!
const box = (words: string) =>
  [...sheet().querySelectorAll('label')]
    .find((one) => one.textContent?.startsWith(words))!
    .querySelector<HTMLInputElement>('input')!
const go = () => sheet().querySelector<HTMLButtonElement>('.yl-set__submit')!
const starts = () => (world.asked as FleetAction[]).filter((action) => action.op === 'start')

beforeEach(() => {
  world.state = fleet()
  world.asked = []
  world.sent = []
  page = document.createElement('div')
  page.className = 'nd'
  document.body.append(page)
  root = createRoot(page)
})
afterEach(async () => {
  await act(async () => root.unmount())
  page.remove()
})

describe('checks from the chat box', () => {
  it('are not offered on a computer that sends to no other', async () => {
    world.state = fleet({ peers: [laptop] })
    await draw()
    expect(chip()).toBeNull()
    // Where a chat runs is chosen as before.
    expect(page.querySelector('[aria-label^="Runs:"]')).not.toBeNull()
    await draw({ chat })
    expect(chip()).toBeNull()
  })

  it('run several at once on the project the box is on', async () => {
    await draw()
    expect(chip()!.title).toBe('Run checks on Studio')
    await act(async () => chip()!.click())
    expect(sheet().querySelector('select')!.value).toBe('/w/shop')
    expect(go().disabled).toBe(true)
    await act(async () => box('Unit tests').click())
    await act(async () => box('Review').click())
    // An agent is told what to do before it can run.
    expect(go().disabled).toBe(true)
    await act(async () => {
      const field = sheet().querySelector('textarea')!
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(
        field,
        'Review it',
      )
      field.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(starts()).toEqual([])
    await act(async () => go().click())
    expect(starts()).toEqual([
      {
        op: 'start',
        requestId: expect.any(String),
        base: BASE,
        files: ['a.ts'],
        plan: {
          name: 'Unit tests, Review',
          projectPath: '/w/shop',
          steps: [
            { peerId: 'p1', targetId: 't1', version: 'v1' },
            { peerId: 'p1', targetId: 't2', version: 'v1', prompt: 'Review it', parallel: true },
          ],
        },
      },
    ])
    expect(world.sent.some((message) => message.type === 'chat.send')).toBe(false)
  })

  it('go with the server’s thread of the chat, and say when its edits are elsewhere', async () => {
    localStorage.setItem('tastecode.ui.chatAliases', JSON.stringify([['ui-1', 'thread-9']]))
    await draw({ chat: { ...chat, checkout: '/checkouts/1' } })
    await act(async () => chip()!.click())
    expect(sheet().querySelector('[role=note]')?.textContent).toContain('without this chat’s edits')
    await act(async () => box('Unit tests').click())
    await act(async () => go().click())
    expect(starts()[0]).toMatchObject({ threadId: 'thread-9' })
  })

  it('run a saved workflow of the project', async () => {
    const steps = [{ peerId: 'p1', targetId: 't1', version: 'v1', ask: true }]
    world.state = fleet({
      workflows: [
        { id: 'w1', name: 'Release', projectPath: '/w/shop', steps },
        { id: 'w2', name: 'Other', projectPath: '/w/api', steps },
      ],
    })
    await draw()
    await act(async () => chip()!.click())
    const pick = sheet().querySelectorAll('select')[1]!
    expect([...pick.options].map((one) => one.text)).toEqual(['None, choose below', 'Release'])
    await act(async () => {
      pick.value = 'w1'
      pick.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(sheet().textContent).toContain('asks you first')
    await act(async () => go().click())
    expect(starts()[0]).toMatchObject({ plan: { name: 'Release', projectPath: '/w/shop', steps } })
  })

  it('keep what happens in the sheet out of the message', async () => {
    await draw()
    await act(async () => chip()!.click())
    const drop = Object.assign(new Event('drop', { bubbles: true, cancelable: true }), {
      dataTransfer: { types: ['Files'], files: [new File(['x'], 'x.txt')] },
    })
    await act(async () => void sheet().dispatchEvent(drop))
    expect(page.querySelector('.yl-chat .yl-inline')).toBeNull()
  })
})
