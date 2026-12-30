// @vitest-environment happy-dom
import type { Agent } from '@yolren/contracts'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type Roster = { agents: Agent[]; known: boolean; complete: boolean }
const roster = vi.hoisted(() => ({
  now: { agents: [], known: true, complete: true } as Roster,
}))
vi.mock('../agents', async (original) => ({
  ...(await original<object>()),
  useAgents: () => roster.now,
  agentsNow: () => roster.now,
  logoFor: () => '',
}))
const git = vi.hoisted(() => ({ here: false }))
vi.mock('../features/git/where', async (original) => ({
  ...(await original<object>()),
  real: () => true,
  foundGit: () => false,
  findGit: async () => git.here,
}))
vi.mock('../workspace', async (original) => ({
  ...(await original<object>()),
  projectFolders: () => ['E:/p'],
}))
// The row highlight glides with the Web Animations API, which the test page lacks.
vi.mock('../menu', () => ({ light: () => {} }))

const { NewChats } = await import('./NewChats')
const { fixedNow, setFixed } = await import('../features/defaults/fixed')
const { lastChatModel, rememberChatModel } = await import('../models')

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
HTMLElement.prototype.showPopover ??= () => {}
HTMLElement.prototype.hidePopover ??= () => {}
Element.prototype.scrollIntoView ??= () => {}
Element.prototype.animate ??= () => ({ finished: Promise.resolve() }) as unknown as Animation

const agent = (id: string, name: string, models: object[], modes: string[]): Agent =>
  ({
    id,
    name,
    installed: true,
    active: 'default',
    chosen: 'default',
    accounts: [{ id: 'default', builtIn: true, signedIn: true, limits: [], standing: 'ready' }],
    models,
    modes,
  }) as unknown as Agent
const claude = agent(
  'claude-code',
  'Claude Code',
  [
    { id: 'opus', name: 'Opus 5.5', default: true, efforts: ['low', 'high', 'max'] },
    { id: 'haiku', name: 'Haiku 4.5', efforts: [] },
  ],
  ['ask', 'auto', 'review', 'full'],
)
const codex = agent(
  'codex',
  'Codex',
  [{ id: 'gpt-a', name: 'GPT A', default: true, efforts: ['low', 'high'], effort: 'high' }],
  ['ask', 'full'],
)

let root: Root
let page: HTMLElement
const settle = (ms = 0) => act(async () => await new Promise((done) => setTimeout(done, ms)))
const draw = async (agents: Agent[] = [claude, codex]) => {
  roster.now = { agents, known: true, complete: true }
  await act(async () => root.render(<NewChats key={agents.length} />))
  await settle()
}
beforeEach(() => {
  localStorage.clear()
  git.here = false
  page = document.createElement('div')
  page.className = 'nd'
  document.body.append(page)
  root = createRoot(page)
})
afterEach(async () => {
  await act(async () => root.unmount())
  page.remove()
})

const row = (label: string) => page.querySelector<HTMLElement>(`button[aria-label^="${label}: "]`)
const value = (label: string) =>
  row(label)
    ?.getAttribute('aria-label')
    ?.slice(label.length + 2)
const said = () => page.textContent ?? ''
/** The choices of an open menu, each by its first words. */
const choices = () =>
  [...page.querySelectorAll<HTMLElement>('[role="option"]')].map((one) => one.textContent?.trim())
const open = async (label: string) => {
  await act(async () => row(label)!.click())
  await settle()
}
const pick = async (label: string, choice: string) => {
  await open(label)
  const found = [...page.querySelectorAll<HTMLElement>('[role="option"]')].find((one) =>
    one.textContent?.trim().startsWith(choice),
  )
  await act(async () => found!.click())
  await settle(180)
}

describe('Settings › General › New chats', () => {
  it('leaves everything to the last pick until something is chosen', async () => {
    await draw()
    expect(value('Model')).toBe('Last used')
    expect(value('Effort')).toBe('Last used')
    expect(value('Permissions')).toBe('Last used')
    expect(fixedNow()).toEqual({})
  })

  it('fixes a model from the chat box’s own picker, and gives it back', async () => {
    rememberChatModel('claude-code:opus')
    await draw()
    await open('Model')
    expect(page.querySelector('[data-row="last"]')?.getAttribute('aria-selected')).toBe('true')
    const provider = page.querySelector<HTMLElement>('[data-row="provider:codex"]')!
    if (provider.getAttribute('aria-expanded') === 'false') await act(async () => provider.click())
    const model = [...page.querySelectorAll<HTMLElement>('[data-row$="codex:gpt-a"]')].at(-1)!
    await act(async () => model.click())
    await settle(180)
    expect(fixedNow()).toEqual({ model: { key: 'codex:gpt-a', name: 'GPT A' } })
    expect(value('Model')).toBe('GPT A')
    // What was picked last in a chat is none of this page's business.
    expect(lastChatModel()).toBe('claude-code:opus')

    await open('Model')
    const last = page.querySelector<HTMLElement>('[data-row="last"]')!
    expect(last.getAttribute('aria-selected')).toBe('false')
    await act(async () => last.click())
    expect(fixedNow().model).toBeUndefined()
    expect(value('Model')).toBe('Last used')
  })

  it('offers the efforts of the model and the modes its agent can run', async () => {
    setFixed({ model: { key: 'codex:gpt-a', name: 'GPT A' } })
    await draw()
    await open('Effort')
    expect(choices()).toEqual(['Last used', 'Low', 'High'])
    await pick('Effort', 'High')
    await open('Permissions')
    expect(choices()).toEqual(['Last used', 'Ask first', 'Full access'])
    await pick('Permissions', 'Full access')
    expect(fixedNow()).toMatchObject({ effort: 'high', mode: 'full' })
    await pick('Permissions', 'Last used')
    expect(fixedNow().mode).toBeUndefined()
  })

  it('has no effort where the model has none', async () => {
    setFixed({ model: { key: 'claude-code:haiku', name: 'Haiku 4.5' } })
    await draw()
    expect(row('Effort')).toBeNull()
  })

  it('says when the chosen model cannot be had, and keeps it', async () => {
    setFixed({ model: { key: 'codex:gpt-a', name: 'GPT A' } })
    await draw([claude])
    expect(value('Model')).toBe('GPT A')
    expect(said()).toContain('Not available now, so the last used one')
    await draw([claude, codex])
    expect(said()).not.toContain('Not available now')
  })

  it('says when the model has not that effort or its agent not that mode', async () => {
    setFixed({ model: { key: 'codex:gpt-a', name: 'GPT A' }, effort: 'max', mode: 'auto' })
    await draw()
    expect(said()).toContain('GPT A has no Max')
    expect(value('Effort')).toBe('High')
    expect(said()).toContain('Codex can’t run in Auto-approve')
    expect(value('Permissions')).toBe('Ask first')
  })

  it('asks where chats run only once a project has Git', async () => {
    await draw()
    expect(row('Where they run')).toBeNull()
    git.here = true
    await draw([claude])
    expect(value('Where they run')).toBe('Local')
    await pick('Where they run', 'Worktree')
    expect(fixedNow()).toEqual({ place: 'worktree' })
    await pick('Where they run', 'Local')
    expect(fixedNow()).toEqual({})
  })
})
