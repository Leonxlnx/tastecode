// @vitest-environment happy-dom
import type { ClientMessage, HostMessage, RepoState } from '@yolren/contracts'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Changes } from '../host'

/** What the engine answers, by message type; each call is kept. */
const engine = {
  answers: {} as Record<string, (message: ClientMessage) => Partial<HostMessage>>,
  sent: [] as ClientMessage[],
}
vi.mock('../host', () => ({
  host: { engine: true, available: true },
  request: async (make: (id: string) => ClientMessage, reply: string) => {
    const message = make(`ask-${engine.sent.length + 1}`)
    engine.sent.push(message)
    const answer = engine.answers[message.type]?.(message) ?? {}
    return { type: reply, id: 'id' in message ? message.id : '', ...answer }
  },
}))
vi.mock('../chat/store', () => ({ useCurrentChat: () => null, useSummary: () => undefined }))
// The running mark's dots are drawn by a worker the test page doesn't have.
vi.mock('../running', () => ({ drawRunning: () => () => {} }))
// Hints open as popovers, which the test page doesn't draw.
vi.mock('../Tip', () => ({ Tip: () => null }))

const { CommitBox, pullRequestFrom } = await import('./Commit')
const { onPullRequestAsk } = await import('../features/commit/ask')

const HASH = 'a'.repeat(40)
const change = (file: string, added = 1) => ({
  file,
  status: 'modified' as const,
  added,
  removed: 0,
})
const changes = (files = [change('a.ts'), change('b.ts'), change('c.ts')]): Changes => ({
  repo: true,
  root: 'E:/work/app',
  branch: 'feature',
  files,
})

let root: Root
let place: HTMLDivElement
let changed = 0
const draw = (data: Changes) =>
  act(async () =>
    root.render(
      <CommitBox path="E:/work/app" changes={data} active onChanged={() => void changed++} />,
    ),
  )
const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 0)))
const $ = <T extends Element = HTMLElement>(selector: string) =>
  place.querySelector<T & Element>(selector)
const button = (words: string | RegExp) =>
  [...place.querySelectorAll('button')].find((one) =>
    typeof words === 'string' ? one.textContent === words : words.test(one.textContent ?? ''),
  )
async function type(field: HTMLTextAreaElement | HTMLInputElement, text: string) {
  const proto = Object.getPrototypeOf(field) as object
  await act(async () => {
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(field, text)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
const press = (target: Element, key: string, mods: KeyboardEventInit = {}) =>
  act(async () => {
    target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, ...mods }))
  })
const click = (target: Element | undefined | null) =>
  act(async () => {
    ;(target as HTMLElement).click()
  })
const state = (value: RepoState) => () => ({ state: value })

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  engine.sent = []
  engine.answers = { 'repo.read': state({ branch: 'feature' }) }
  changed = 0
  place = document.createElement('div')
  document.body.append(place)
  root = createRoot(place)
})
afterEach(async () => {
  await act(async () => root.unmount())
  place.remove()
})

describe('the commit box at the foot of Changes', () => {
  it('commits what Changes lists with the message, from the keyboard too', async () => {
    engine.answers['repo.commit'] = () => ({ commit: HASH, branch: 'feature' })
    await draw(changes())
    await settle()
    const go = button('Commit 3 files')!
    expect(go.disabled).toBe(true)
    const field = $<HTMLTextAreaElement>('.f-commit-box textarea')!
    await type(field, 'Fix the thing')
    expect(go.disabled).toBe(false)
    await press(field, 'Enter', { ctrlKey: true })
    await settle()
    expect(engine.sent.find((one) => one.type === 'repo.commit')).toMatchObject({
      path: 'E:/work/app',
      message: 'Fix the thing',
    })
    expect($('.f-commit-done')?.textContent).toBe('Committed aaaaaaa to feature')
    expect(field.value).toBe('')
    expect(changed).toBe(1)
  })

  it('says why nothing was committed, under the box', async () => {
    engine.answers['repo.commit'] = () => ({ error: 'There is nothing to commit.' })
    await draw(changes())
    await settle()
    await type($<HTMLTextAreaElement>('.f-commit-box textarea')!, 'Fix')
    await click(button('Commit 3 files'))
    await settle()
    expect($('[role=alert]')?.textContent).toBe('There is nothing to commit.')
    expect(changed).toBe(0)
  })

  it('drafts a message, and drops it when the changes move on unless it was edited', async () => {
    engine.answers['repo.draft'] = () => ({ message: 'fix: keep the thing' })
    await draw(changes())
    await settle()
    const field = $<HTMLTextAreaElement>('.f-commit-box textarea')!
    await click(button('Draft'))
    await settle()
    expect(field.value).toBe('fix: keep the thing')
    await draw(changes([change('a.ts', 5), change('b.ts'), change('c.ts')]))
    expect(field.value).toBe('')
    await click(button('Draft'))
    await settle()
    await type(field, 'fix: keep the thing, mine')
    await draw(changes([change('a.ts', 9)]))
    expect(field.value).toBe('fix: keep the thing, mine')
  })

  it('pushes the commits its upstream lacks, and shows a refusal', async () => {
    engine.answers['repo.read'] = state({
      branch: 'feature',
      push: { ahead: 2, upstream: 'origin/feature' },
    })
    let refuse = false
    engine.answers['repo.push'] = () =>
      refuse
        ? {
            error:
              'origin has commits this branch does not have. Pull them first, then push again.',
          }
        : { branch: 'feature', remote: 'origin' }
    await draw(changes([]))
    await settle()
    const push = button(/^Push/)!
    expect(push.textContent).toBe('Push2')
    expect(push.getAttribute('aria-label')).toBe('Push 2 commits to origin/feature')
    await click(push)
    await settle()
    expect($('.f-commit-done')?.textContent).toBe('Pushed feature to origin')
    // Read again, asking GitHub afresh.
    expect(engine.sent.filter((one) => one.type === 'repo.read').at(-1)).toMatchObject({
      fresh: true,
    })
    refuse = true
    await click(button(/^Push/))
    await settle()
    expect($('[role=alert]')?.textContent).toMatch(/has commits this branch does not have/)
  })

  it('publishes a branch never pushed', async () => {
    engine.answers['repo.read'] = state({ branch: 'feature', push: { ahead: 0 } })
    await draw(changes([]))
    await settle()
    expect(button('Publish')?.getAttribute('aria-label')).toBe('Publish feature to origin')
  })

  it('opens a pull request from the last commit’s message, then on its page', async () => {
    engine.answers['repo.commit'] = () => ({ commit: HASH, branch: 'feature' })
    engine.answers['repo.read'] = state({
      branch: 'feature',
      create: { branch: 'feature', base: 'main' },
    })
    engine.answers['repo.pr'] = () => ({
      pr: { repo: 'owner/app', number: 12, url: 'https://github.com/owner/app/pull/12' },
    })
    const asked: unknown[] = []
    const stop = onPullRequestAsk(() => asked.push(true))
    await draw(changes())
    await settle()
    await type($<HTMLTextAreaElement>('.f-commit-box textarea')!, 'Add the thing\n\nWhy it helps.')
    await click(button('Commit 3 files'))
    await settle()
    await click(button('Create PR'))
    expect($<HTMLInputElement>('.f-commit-title')!.value).toBe('Add the thing')
    expect($<HTMLTextAreaElement>('.f-commit-form textarea')!.value).toBe('Why it helps.')
    await click($('.f-commit-switch'))
    await click($('.f-commit-form button[aria-label="Create"]'))
    await settle()
    expect(engine.sent.find((one) => one.type === 'repo.pr')).toMatchObject({
      title: 'Add the thing',
      body: 'Why it helps.',
      draft: true,
      base: 'main',
    })
    expect($('.f-commit-form')).toBeNull()
    expect($('.f-commit-done')?.textContent).toBe('Opened pull request #12Show')
    expect(asked).toHaveLength(1)
    stop()
  })

  it('says when the branch already has a pull request, and keeps the form', async () => {
    engine.answers['repo.read'] = state({ branch: 'feature', create: { branch: 'feature' } })
    engine.answers['repo.pr'] = () => ({
      error: 'feature already has an open pull request into main.',
    })
    await draw(changes([]))
    await settle()
    await click(button('Create PR'))
    await type($<HTMLInputElement>('.f-commit-title')!, 'Again')
    await click($('.f-commit-form button[aria-label="Create"]'))
    await settle()
    expect($('[role=alert]')?.textContent).toBe(
      'feature already has an open pull request into main.',
    )
    expect($('.f-commit-form')).not.toBeNull()
  })

  it('shows the branch’s pull request, which opens on the Pull requests page', async () => {
    engine.answers['repo.read'] = state({
      branch: 'feature',
      pr: {
        repo: 'owner/app',
        number: 12,
        title: 'Add the thing',
        url: 'https://github.com/owner/app/pull/12',
        state: 'open',
        checks: '',
        branch: 'feature',
      },
    })
    const asked: unknown[] = []
    const stop = onPullRequestAsk(() => asked.push(true))
    await draw(changes([]))
    await settle()
    const chip = $('.f-commit-pr')!
    expect(chip.textContent).toContain('#12')
    await click(chip)
    expect(asked).toHaveLength(1)
    stop()
  })

  it('shows nothing when there’s nothing to commit, push or open', async () => {
    await draw(changes([]))
    await settle()
    expect($('.f-commit')).toBeNull()
  })

  it('a pull request’s title and body from a commit message', () => {
    expect(pullRequestFrom('Subject\r\n\r\nBody line\nmore')).toEqual({
      title: 'Subject',
      body: 'Body line\nmore',
    })
    expect(pullRequestFrom(null)).toEqual({ title: '', body: '' })
  })
})
