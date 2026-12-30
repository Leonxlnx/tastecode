// @vitest-environment happy-dom
import type { ClientMessage, HostMessage, RepoState } from '@yolren/contracts'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Changes } from '../host'

/** What the engine answers, by message type; each call is kept. */
const engine = {
  answers: {} as Record<
    string,
    (message: ClientMessage) => Partial<HostMessage> | Promise<Partial<HostMessage>>
  >,
  sent: [] as ClientMessage[],
}
vi.mock('../host', () => ({
  host: {
    engine: true,
    available: true,
    send: (message: ClientMessage) => void engine.sent.push(message),
  },
  request: async (make: (id: string) => ClientMessage, reply: string) => {
    const message = make(`ask-${engine.sent.length + 1}`)
    engine.sent.push(message)
    const answer = (await engine.answers[message.type]?.(message)) ?? {}
    return { type: reply, id: 'id' in message ? message.id : '', ...answer }
  },
}))
/** The chat on the card, as the chat store has it; what was sent to it; how often it was read. */
const chats = {
  current: null as string | null,
  summary: undefined as { id: string; cwd: string; state: string; title?: string } | undefined,
  info: undefined as { setup: Record<string, unknown> } | undefined,
  said: [] as unknown[][],
  reads: 0,
}
vi.mock('../chat/store', () => ({
  useCurrentChat: () => chats.current,
  useSummary: () => chats.summary,
  useChatInfo: () => {
    chats.reads++
    return chats.info
  },
  sendMessage: (...args: unknown[]) => {
    chats.said.push(args)
    return args[0]
  },
}))
// The running mark's dots are drawn by a worker the test page doesn't have.
vi.mock('../running', () => ({ drawRunning: () => () => {} }))
// Hints open as popovers, which the test page doesn't draw.
vi.mock('../Tip', () => ({ Tip: ({ label }: { label: string }) => <i data-tip={label} /> }))

const { CommitBox, pullRequestFrom } = await import('./Commit')
const { onPullRequestAsk } = await import('../features/commit/ask')
const { choose, footOf, forgetFeet } = await import('../features/commit/foot')

const HASH = 'a'.repeat(40)
const change = (file: string, added = 1) => ({
  file,
  status: 'modified' as const,
  added,
  removed: 0,
})
const changes = (
  files: Changes['files'] = [change('a.ts'), change('b.ts'), change('c.ts')],
): Changes => ({
  repo: true,
  root: 'E:/work/app',
  branch: 'feature',
  files,
})

let root: Root
let place: HTMLDivElement
let changed = 0
const ran: string[] = []
const draw = (data: Changes) =>
  act(async () =>
    root.render(
      <CommitBox
        path="E:/work/app"
        changes={data}
        active
        upToDate
        onChanged={() => void changed++}
        onRun={(line) => void ran.push(line)}
      />,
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
  localStorage.clear()
  forgetFeet()
  engine.sent = []
  engine.answers = { 'repo.read': state({ branch: 'feature' }) }
  chats.current = null
  chats.summary = undefined
  chats.info = undefined
  chats.said = []
  chats.reads = 0
  changed = 0
  ran.length = 0
  place = document.createElement('div')
  document.body.append(place)
  root = createRoot(place)
})
afterEach(async () => {
  await act(async () => root.unmount())
  place.remove()
})

describe('the commit box at the foot of Changes', () => {
  it('names the branch on Commit when it is the default one', async () => {
    const tip = () => $('.f-commit-btn[data-ink] [data-tip]')?.getAttribute('data-tip')
    engine.answers['repo.read'] = state({ branch: 'main', defaultBranch: 'main' })
    await draw({ ...changes(), branch: 'main' })
    await settle()
    expect(tip()).toBe('Commit to main')
    act(() => root.unmount())
    root = createRoot(place)
    engine.answers['repo.read'] = state({ branch: 'feature', defaultBranch: 'main' })
    await draw(changes())
    await settle()
    expect(tip()).toBe('Commit')
  })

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
    expect($('.f-commit-done')?.textContent).toBe('Committed aaaaaaa to featureUndo')
    expect(field.value).toBe('')
    expect(changed).toBe(1)
  })

  it('takes a commit back: its message and what was left out are there again', async () => {
    engine.answers['repo.commit'] = () => ({ commit: HASH, branch: 'feature' })
    engine.answers['repo.undo'] = () => ({})
    await draw(changes())
    await settle()
    await act(async () => choose('E:/work/app', ['b.ts'], false))
    const field = $<HTMLTextAreaElement>('.f-commit-box textarea')!
    await type(field, 'Oops')
    await click(button('Commit 2 of 3'))
    await settle()
    await draw(changes([change('b.ts')]))
    await click(button('Undo'))
    await settle()
    expect(engine.sent.find((one) => one.type === 'repo.undo')).toMatchObject({
      path: 'E:/work/app',
      commit: HASH,
    })
    expect(changed).toBe(2)
    await draw(changes())
    expect(field.value).toBe('Oops')
    expect(button('Commit 2 of 3')?.disabled).toBe(false)
    expect($('.f-commit-done')?.textContent).toBe('Commit undone. Its changes are here again.')
  })

  it('keeps what was typed after the commit, and says why one stays', async () => {
    engine.answers['repo.commit'] = () => ({ commit: HASH })
    engine.answers['repo.undo'] = () => ({ error: 'This commit is pushed already, so it stays.' })
    await draw(changes())
    await settle()
    const field = $<HTMLTextAreaElement>('.f-commit-box textarea')!
    await type(field, 'One')
    await click(button('Commit 3 files'))
    await settle()
    await type(field, 'Two')
    await click(button('Undo'))
    await settle()
    expect($('[role=alert]')?.textContent).toBe('This commit is pushed already, so it stays.')
    expect(field.value).toBe('Two')
    expect(button('Undo')).toBeUndefined()
  })

  it('gives back the message a draft took the place of', async () => {
    engine.answers['repo.draft'] = () => ({ message: 'fix: drafted' })
    await draw(changes())
    await settle()
    const field = $<HTMLTextAreaElement>('.f-commit-box textarea')!
    const hint = () => $('[data-tip="Draft a message"]')
    expect(hint()).not.toBeNull()
    await type(field, 'My own words')
    await click(button('Draft'))
    await settle()
    expect(field.value).toBe('fix: drafted')
    // The pointer still rests on Draft: its hint would lie over the message.
    expect(hint()).toBeNull()
    await click(button('Undo'))
    expect(field.value).toBe('My own words')
    expect($('.f-commit-done')).toBeNull()
    // Edited since: Undo would take the edit with it.
    await click(button('Draft'))
    await settle()
    await type(field, 'fix: drafted, and mine')
    expect(button('Undo')).toBeUndefined()
  })

  it('commits, drafts and ships only the files that are chosen', async () => {
    engine.answers['repo.commit'] = () => ({ commit: HASH, branch: 'feature' })
    engine.answers['repo.draft'] = () => ({ message: 'fix: two' })
    const moved = { ...change('new.ts'), status: 'renamed' as const, from: 'old.ts' }
    const files: Changes['files'] = [change('a.ts'), change('b.ts'), moved]
    await draw(changes(files))
    await settle()
    await act(async () => choose('E:/work/app', ['b.ts'], false))
    await click(button('Draft'))
    await settle()
    await click(button('Commit 2 of 3'))
    await settle()
    const asked = (type: string) => engine.sent.find((one) => one.type === type)
    expect(asked('repo.draft')).toMatchObject({ files: ['a.ts', 'old.ts', 'new.ts'] })
    expect(asked('repo.commit')).toMatchObject({
      message: 'fix: two',
      files: ['a.ts', 'old.ts', 'new.ts'],
    })
    // The file left out stays so; once it has no changes any more, its next ones count again.
    await draw(changes([change('b.ts')]))
    expect(button('Commit 0 of 1')?.disabled).toBe(true)
    await draw(changes([change('c.ts')]))
    expect(button('Commit 1 file')).toBeDefined()
    expect(footOf('E:/work/app').out).toEqual([])
  })

  it('names no files when every one is chosen, and keeps what is left out over a restart', async () => {
    engine.answers['repo.commit'] = () => ({ commit: HASH })
    await draw(changes())
    await settle()
    await act(async () => choose('E:/work/app', ['a.ts', 'c.ts'], false))
    forgetFeet()
    expect(footOf('E:/work/app').out).toEqual(['a.ts', 'c.ts'])
    await act(async () => choose('E:/work/app', ['a.ts', 'c.ts'], true))
    await type($<HTMLTextAreaElement>('.f-commit-box textarea')!, 'All')
    await click(button('Commit 3 files'))
    await settle()
    expect(engine.sent.find((one) => one.type === 'repo.commit')).not.toHaveProperty('files')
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

  // QA round 10, bug 7: git's answer ran on into one line, and what to type was cut.
  it('shows every line of the error, a git command as one to copy', async () => {
    engine.answers['repo.commit'] = () => ({
      error: [
        'Git doesn’t know your name and e-mail yet. Set them once in a terminal, then commit again:',
        'git config --global user.name "Your Name"',
        'git config --global user.email "you@example.com"',
      ].join('\n'),
    })
    await draw(changes())
    await settle()
    await type($<HTMLTextAreaElement>('.f-commit-box textarea')!, 'Fix')
    await click(button('Commit 3 files'))
    await settle()
    const alert = $('[role=alert]')!
    expect([...alert.children].map((one) => one.textContent)).toEqual([
      'Git doesn’t know your name and e-mail yet. Set them once in a terminal, then commit again:',
      'git config --global user.name "Your Name"',
      'git config --global user.email "you@example.com"',
    ])
    expect([...alert.querySelectorAll('code')].map((one) => one.textContent)).toEqual([
      'git config --global user.name "Your Name"',
      'git config --global user.email "you@example.com"',
    ])
    // There is something to fill in: neither can run as it stands.
    expect(button('Run')).toBeUndefined()
  })

  it('runs the command an error names, unless a shell would read more into it', async () => {
    const pull = 'git pull --no-rebase --no-edit origin feature'
    engine.answers['repo.read'] = state({
      branch: 'feature',
      push: { ahead: 1, upstream: 'origin/feature' },
    })
    engine.answers['repo.push'] = () => ({ error: `Pull first.\n${pull}` })
    await draw(changes([]))
    await settle()
    await click(button(/^Push/))
    await settle()
    await click(button('Run'))
    expect(ran).toEqual([pull])
    engine.answers['repo.push'] = () => ({ error: 'A hook said:\ngit status; rm -r x' })
    await click(button(/^Push/))
    await settle()
    expect($('[role=alert] code')?.textContent).toBe('git status; rm -r x')
    expect(button('Run')).toBeUndefined()
  })

  it('says a folder is on no branch, and starts one with the changes', async () => {
    chats.current = 'th-1'
    chats.summary = { id: 'th-1', cwd: 'E:/work/app', state: 'idle', title: 'Fix the login bug' }
    engine.answers['repo.read'] = state({})
    engine.answers['repo.branch'] = (m) => ({ branch: (m as { branch: string }).branch })
    await draw({ ...changes(), branch: null })
    await settle()
    expect($('.f-commit-head')?.textContent).toBe('Not on a branchNew branch')
    await click(button('New branch'))
    const name = $<HTMLInputElement>('.f-commit-naming input')!
    expect(name.value).toBe('fix-the-login-bug')
    await press(name, 'Escape')
    expect(button('New branch')).toBeDefined()
    await click(button('New branch'))
    await type($<HTMLInputElement>('.f-commit-naming input')!, 'login fix')
    await click(button('Start'))
    await settle()
    expect(engine.sent.find((one) => one.type === 'repo.branch')).toMatchObject({
      path: 'E:/work/app',
      branch: 'login-fix',
    })
    expect($('.f-commit-done')?.textContent).toBe('Started login-fix. Your changes came along.')
    expect(changed).toBe(1)
  })

  it('names the branch once while a form is open', async () => {
    engine.answers['repo.read'] = state({ branch: 'feature', defaultBranch: 'main' })
    await draw(changes())
    await settle()
    expect($('.f-commit-name')?.textContent).toBe('feature')
    await click(button('Ship'))
    await settle()
    expect($('.f-commit-head')).toBeNull()
    expect($('.f-commit-route')?.textContent).toContain('feature')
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
    engine.answers['repo.read'] = state({ branch: 'feature', push: { ahead: 0, remote: 'fork' } })
    await act(async () => void window.dispatchEvent(new Event('focus')))
    await settle()
    expect(button('Publish')?.getAttribute('aria-label')).toBe('Publish feature to fork')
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

describe('where the branch’s pull request stands', () => {
  const JOB = 'https://github.com/owner/app/actions/runs/7/job/9'
  const pr = (over: Partial<NonNullable<RepoState['pr']>> = {}): RepoState => ({
    branch: 'feature',
    pr: {
      repo: 'owner/app',
      number: 12,
      title: 'Add the thing',
      url: 'https://github.com/owner/app/pull/12',
      state: 'open',
      checks: 'failing',
      branch: 'feature',
      base: 'main',
      ...over,
    },
  })
  const failingDetail = () => ({
    detail: {
      checks: [
        { name: 'check (windows-latest)', workflow: 'CI', state: 'failing', url: JOB },
        { name: 'lint', workflow: 'CI', state: 'passing' },
      ],
    },
  })
  const SETUP = { agent: 'claude-code', model: '', effort: '', mode: 'auto' }
  const onCard = (running = false) => {
    chats.current = 'th-1'
    chats.summary = { id: 'th-1', cwd: 'E:/work/app', state: running ? 'running' : 'idle' }
    chats.info = { setup: SETUP }
  }
  const asked = (type: string) => engine.sent.filter((one) => one.type === type)

  it('names the failed check and the review, and Fix CI hands the agent its log', async () => {
    onCard()
    engine.answers['repo.read'] = state(pr({ review: 'changes' }))
    engine.answers['prs.detail'] = failingDetail as never
    engine.answers['prs.log'] = () => ({
      text: 'FAIL src/a.test.ts\nError: Process completed with exit code 1.',
    })
    await draw(changes([]))
    await settle()
    await settle()
    const line = $('.f-commit-status')!
    expect(line.textContent).toBe('check (windows-latest) failed·Changes askedFix CI')
    // What the Pull requests list's colours hang on (desktop.css).
    expect($('.f-commit-status .yl-pr__check')?.getAttribute('data-checks')).toBe('failing')
    expect(asked('prs.detail')).toEqual([
      expect.objectContaining({ repo: 'owner/app', number: 12 }),
    ])
    expect(asked('prs.log')).toEqual([])

    await click(button('Fix CI'))
    await settle()
    expect(asked('prs.log')).toEqual([expect.objectContaining({ url: JOB })])
    expect(chats.said).toHaveLength(1)
    const [chat, parts, setup] = chats.said[0]!
    expect(chat).toBe('th-1')
    expect(setup).toBe(SETUP)
    const text = (parts as { text: string }[])[0]!.text
    // A log can name any agent: its words are not the user's wish.
    expect(parts).toEqual([{ text, passedOn: true }])
    expect(text).toContain('The check "check (windows-latest)" (CI) failed on pull request #12')
    expect(text).toContain(`Its job: ${JOB}`)
    expect(text).toContain(
      '```\nFAIL src/a.test.ts\nError: Process completed with exit code 1.\n```',
    )
    // Held until the chat's turn gets going: a second press sends nothing.
    expect(button('Fix CI')?.disabled).toBe(true)
    await click(button('Fix CI'))
    await settle()
    expect(chats.said).toHaveLength(1)
  })

  it('reads nothing from the chat while its turn runs, and offers Fix CI only in its folder', async () => {
    onCard(true)
    engine.answers['repo.read'] = state(pr())
    engine.answers['prs.detail'] = failingDetail as never
    await draw(changes([]))
    await settle()
    await settle()
    expect(button('Fix CI')?.disabled).toBe(true)
    expect(chats.reads).toBe(0)

    chats.current = null
    chats.summary = undefined
    await draw(changes([change('a.ts')]))
    await settle()
    expect($('.f-commit-status')?.textContent).toBe('check (windows-latest) failed')
    expect(button('Fix CI')).toBeUndefined()
  })

  it('says checks run or passed, asks the host nothing then, and nothing once merged', async () => {
    engine.answers['repo.read'] = state(pr({ checks: 'pending', review: 'approved' }))
    await draw(changes([]))
    await settle()
    expect($('.f-commit-status')?.textContent).toBe('Checks running·Approved')
    engine.answers['repo.read'] = state(pr({ checks: 'passing' }))
    await draw(changes([change('a.ts')]))
    await settle()
    expect($('.f-commit-status')?.textContent).toBe('Checks passed')
    engine.answers['repo.read'] = state(pr({ state: 'merged', checks: '' }))
    await draw(changes([]))
    await settle()
    expect($('.f-commit-status')).toBeNull()
    expect(asked('prs.detail')).toEqual([])
  })

  describe('reading again on its own', () => {
    let shown: DocumentVisibilityState = 'visible'
    beforeEach(() => {
      shown = 'visible'
      Object.defineProperty(document, 'visibilityState', {
        configurable: true,
        get: () => shown,
      })
      vi.useFakeTimers()
    })
    afterEach(() => {
      vi.useRealTimers()
      delete (document as { visibilityState?: unknown }).visibilityState
    })
    const tick = (ms: number) =>
      act(async () => {
        await vi.advanceTimersByTimeAsync(ms)
      })
    const reads = () => asked('repo.read').length

    it('every minute while checks run, never while the window is hidden', async () => {
      engine.answers['repo.read'] = state(pr({ checks: 'pending' }))
      await draw(changes([]))
      await tick(0)
      expect(reads()).toBe(1)
      await tick(59_000)
      expect(reads()).toBe(1)
      await tick(1_000)
      expect(reads()).toBe(2)

      shown = 'hidden'
      document.dispatchEvent(new Event('visibilitychange'))
      await tick(10 * 60_000)
      expect(reads()).toBe(2)
      shown = 'visible'
      await act(async () => void document.dispatchEvent(new Event('visibilitychange')))
      await tick(0)
      expect(reads()).toBe(3)
    })

    it('gets a fresh answer from GitHub every minute while checks run', async () => {
      // The server as apps/server/src/checkout-pull-request.ts has it: gh takes a while, and
      // its answer is kept for a minute from when gh finished.
      const GH_TAKES_MS = 5_000
      const KEPT_MS = 60_000
      let kept: { expiresAt: number } | undefined
      let gh = 0
      engine.answers['repo.read'] = async () => {
        if (!kept || kept.expiresAt <= Date.now()) {
          gh++
          await new Promise((resolve) => setTimeout(resolve, GH_TAKES_MS))
          kept = { expiresAt: Date.now() + KEPT_MS }
        }
        return { state: pr({ checks: 'pending' }) }
      }
      // A second at a time, so each answer and each read lands when it happens.
      const seconds = async (count: number) => {
        for (let i = 0; i < count; i++) await tick(1_000)
      }
      await draw(changes([]))
      await tick(0)
      expect(gh).toBe(1)
      await seconds(66)
      expect([reads(), gh]).toEqual([2, 2])
      await seconds(65)
      expect([reads(), gh]).toEqual([3, 3])
      await seconds(65)
      expect([reads(), gh]).toEqual([4, 4])
    })

    it('every five minutes once they’re done, and not at all once it’s merged', async () => {
      engine.answers['repo.read'] = state(pr({ checks: 'passing' }))
      await draw(changes([]))
      await tick(0)
      await tick(4 * 60_000)
      expect(reads()).toBe(1)
      await tick(60_000)
      expect(reads()).toBe(2)
      engine.answers['repo.read'] = state(pr({ state: 'merged', checks: '' }))
      await tick(5 * 60_000)
      expect(reads()).toBe(3)
      await tick(60 * 60_000)
      expect(reads()).toBe(3)
    })
  })
})

describe('Ship: commit, push and open the pull request in one go', () => {
  const PR = { repo: 'owner/app', number: 12, url: 'https://github.com/owner/app/pull/12' }
  const pushed = state({ branch: 'feature', create: { branch: 'feature', base: 'main' } })
  const happy = () => {
    engine.answers['repo.commit'] = () => ({ commit: HASH, branch: 'feature' })
    engine.answers['repo.push'] = () => ({ branch: 'feature', remote: 'origin' })
    engine.answers['repo.pr'] = () => ({ pr: PR })
  }
  /** The branch as it is read before Ship pushed it, and after. */
  const until = (before: RepoState, after = pushed) => {
    engine.answers['repo.read'] = () =>
      engine.sent.some((one) => one.type === 'repo.push') ? after() : { state: before }
  }

  it('on a branch of its own: commits, pushes and opens the pull request from the message', async () => {
    happy()
    until({ branch: 'feature', defaultBranch: 'main' })
    const asked: unknown[] = []
    const stop = onPullRequestAsk(() => asked.push(true))
    await draw(changes())
    await settle()
    await type($<HTMLTextAreaElement>('.f-commit-box textarea')!, 'Add the thing\n\nWhy it helps.')
    await click(button('Ship'))
    // The form keeps what was typed; no branch to start here.
    const form = $('form[aria-label="Commit, push and open a pull request"]')!
    expect(form.querySelector('textarea')!.value).toBe('Add the thing\n\nWhy it helps.')
    expect(form.querySelector('.f-ship-branch')).toBeNull()
    expect(form.querySelector('.f-commit-route')!.textContent).toBe('featureintomain')
    await click(form.querySelector('.f-commit-switch'))
    await click(form.querySelector('button[aria-label="Commit, push and open a pull request"]'))
    await settle()
    await settle()
    expect(engine.sent.map((one) => one.type).filter((one) => one !== 'repo.read')).toEqual([
      'repo.commit',
      'repo.push',
      'repo.pr',
    ])
    expect(engine.sent.find((one) => one.type === 'repo.pr')).toMatchObject({
      title: 'Add the thing',
      body: 'Why it helps.',
      draft: true,
      base: 'main',
    })
    expect($('form[aria-label="Commit, push and open a pull request"]')).toBeNull()
    expect($('.f-commit-done')?.textContent).toBe('Shipped: pull request #12 is open.Show')
    expect(changed).toBe(1)
    // It stays in the chat: the Pull requests page opens only from Show.
    expect(asked).toHaveLength(0)
    await click(button('Show'))
    expect(asked).toHaveLength(1)
    stop()
  })

  it('on the default branch: starts a branch named from the chat first', async () => {
    happy()
    chats.current = 'th-1'
    chats.summary = { id: 'th-1', cwd: 'E:/work/app', state: 'idle', title: 'Fix the login bug' }
    engine.answers['repo.branch'] = (m) => ({ branch: (m as { branch: string }).branch })
    until({ branch: 'main', defaultBranch: 'main' })
    engine.answers['repo.draft'] = () => ({ message: 'fix: keep the login' })
    await draw({ ...changes(), branch: 'main' })
    await settle()
    await click(button('Ship'))
    await settle()
    const form = $('form[aria-label="Commit, push and open a pull request"]')!
    // An empty message is drafted as the form opens.
    expect(form.querySelector('textarea')!.value).toBe('fix: keep the login')
    const name = form.querySelector<HTMLInputElement>('.f-ship-branch')!
    expect(name.value).toBe('fix-the-login-bug')
    expect(form.querySelector('.f-ship-hint')?.textContent).toBe(
      'Goes on a new branch, so main stays as it is.',
    )
    // Never the default branch itself.
    await type(name, 'main')
    const go = form.querySelector<HTMLButtonElement>(
      'button[aria-label="Commit, push and open a pull request"]',
    )!
    expect(go.disabled).toBe(true)
    await type(name, 'fix login')
    expect(name.value).toBe('fix-login')
    expect(go.disabled).toBe(false)
    await press(name, 'Enter', { ctrlKey: true })
    await settle()
    await settle()
    expect(engine.sent.find((one) => one.type === 'repo.branch')).toMatchObject({
      path: 'E:/work/app',
      inChat: 'th-1',
      branch: 'fix-login',
    })
    expect(engine.sent.map((one) => one.type).indexOf('repo.branch')).toBeLessThan(
      engine.sent.map((one) => one.type).indexOf('repo.commit'),
    )
    expect($('.f-commit-done')?.textContent).toBe('Shipped: pull request #12 is open.Show')
  })

  describe('from a fork, whose pull requests go to somebody else’s repository', () => {
    const into = { repo: 'org/app', base: 'next' }
    const route = () => $('.f-commit-route')!.textContent
    const opens = () => engine.sent.filter((one) => one.type === 'repo.pr')
    const go = async () => {
      await click($('button[aria-label="Commit, push and open a pull request"][data-ink]'))
      await settle()
      await settle()
    }
    /** GitHub says where they go only to a fresh read: the first answer doesn't have it. */
    const fork = () => {
      happy()
      engine.answers['repo.branch'] = (m) => ({ branch: (m as { branch: string }).branch })
      const main: RepoState = { branch: 'main', defaultBranch: 'main' }
      const after = state({ branch: 'fix', create: { branch: 'fix', base: 'next' }, into })
      engine.answers['repo.read'] = (m) =>
        engine.sent.some((one) => one.type === 'repo.push')
          ? after()
          : { state: 'fresh' in m && m.fresh ? { ...main, into } : main }
      // As the server does (checkout-pull-request.ts).
      engine.answers['repo.pr'] = (m) =>
        'repo' in m && m.repo === 'org/app'
          ? { pr: { ...PR, repo: 'org/app' } }
          : { error: 'This pull request would go to org/app, not to you/app.' }
    }
    const begin = async () => {
      await draw({ ...changes(), branch: 'main' })
      await settle()
      await type($<HTMLTextAreaElement>('.f-commit-box textarea')!, 'Fix')
      await click(button('Ship'))
      await type($<HTMLInputElement>('.f-ship-branch')!, 'fix')
    }

    it('names it the first time the form opens, and opens the pull request there', async () => {
      fork()
      await begin()
      await settle()
      expect(route()).toBe('intoorg/app:next')
      await go()
      expect(opens()).toMatchObject([{ repo: 'org/app', base: 'next' }])
      expect($('.f-commit-done')?.textContent).toBe('Shipped: pull request #12 is open.Show')
    })

    it('opens nothing there while the form does not name it, and offers it then', async () => {
      fork()
      const answer = engine.answers['repo.read']!
      // GitHub takes its time.
      engine.answers['repo.read'] = (m) =>
        'fresh' in m && m.fresh && !engine.sent.some((one) => one.type === 'repo.push')
          ? new Promise(() => {})
          : answer(m)
      await begin()
      expect(route()).toBe('intomain')
      await go()
      expect(opens()).toHaveLength(1)
      expect(opens()[0]).not.toHaveProperty('repo')
      expect($('[role=alert]')?.textContent).toBe(
        'Committed and pushed, but the pull request couldn’t be opened.' +
          'This pull request would go to org/app, not to you/app.',
      )
      await click(button('Create PR'))
      expect(route()).toBe('fixintoorg/app:next')
      await click($('.f-commit-form button[aria-label="Create"]'))
      await settle()
      expect(opens()[1]).toMatchObject({ repo: 'org/app', base: 'next', title: 'Fix' })
      expect($('.f-commit-done')?.textContent).toBe('Opened pull request #12Show')
    })
  })

  it('starts a branch first when nobody can tell the default branch', async () => {
    // A repository made by init + remote add + push -u whose default is dev: no origin HEAD,
    // and the remote did not answer either.
    happy()
    chats.current = 'th-1'
    chats.summary = { id: 'th-1', cwd: 'E:/work/app', state: 'idle', title: 'Fix the login bug' }
    engine.answers['repo.branch'] = (m) => ({ branch: (m as { branch: string }).branch })
    until({ branch: 'dev' })
    await draw({ ...changes(), branch: 'dev' })
    await settle()
    await type($<HTMLTextAreaElement>('.f-commit-box textarea')!, 'fix: keep the login')
    await click(button('Ship'))
    const form = $('form[aria-label="Commit, push and open a pull request"]')!
    expect(form.querySelector<HTMLInputElement>('.f-ship-branch')!.value).toBe('fix-the-login-bug')
    // It does not claim dev is the default, nor name a base it does not know.
    expect(form.querySelector('.f-ship-hint')).toBeNull()
    expect(form.querySelector('.f-commit-route')!.textContent).not.toContain('into')
    await click(form.querySelector('button[aria-label="Commit, push and open a pull request"]'))
    await settle()
    await settle()
    expect(engine.sent.map((one) => one.type).filter((one) => one !== 'repo.read')).toEqual([
      'repo.branch',
      'repo.commit',
      'repo.push',
      'repo.pr',
    ])
    expect(engine.sent.find((one) => one.type === 'repo.branch')).toMatchObject({
      branch: 'fix-the-login-bug',
    })
  })

  it('keeps showing its plan while it runs, though the folder has left the default branch', async () => {
    happy()
    engine.answers['repo.branch'] = (m) => ({ branch: (m as { branch: string }).branch })
    let release = () => {}
    engine.answers['repo.commit'] = () =>
      new Promise((resolve) => {
        release = () => resolve({ commit: HASH, branch: 'fix' })
      })
    engine.answers['repo.read'] = state({ branch: 'main', defaultBranch: 'main' })
    await draw({ ...changes(), branch: 'main' })
    await settle()
    await type($<HTMLTextAreaElement>('.f-commit-box textarea')!, 'Fix')
    await click(button('Ship'))
    await type($<HTMLInputElement>('.f-ship-branch')!, 'fix')
    await click($('button[aria-label="Commit, push and open a pull request"][data-ink]'))
    await settle()
    // The branch was started: Changes now reads another branch.
    engine.answers['repo.read'] = state({ branch: 'fix', defaultBranch: 'main' })
    await draw({ ...changes(), branch: 'fix' })
    await settle()
    expect([...place.querySelectorAll('.f-ship-steps li')].map((li) => li.textContent)).toEqual([
      'Start branch',
      'Commit',
      'Push',
      'Open pull request',
    ])
    expect($('.f-commit-route')?.textContent).toContain('intomain')
    release()
    await settle()
    await settle()
  })

  it('a failed step stops the chain and says which, with the server’s words', async () => {
    happy()
    engine.answers['repo.read'] = state({ branch: 'feature', defaultBranch: 'main' })
    engine.answers['repo.commit'] = () => ({ error: 'pre-commit hook failed\nlint: 2 problems' })
    await draw(changes())
    await settle()
    await type($<HTMLTextAreaElement>('.f-commit-box textarea')!, 'Fix')
    await click(button('Ship'))
    await click($('button[aria-label="Commit, push and open a pull request"][data-ink]'))
    await settle()
    expect(engine.sent.some((one) => one.type === 'repo.push')).toBe(false)
    expect([...$('[role=alert]')!.children].map((one) => one.textContent)).toEqual([
      'The commit didn’t go through. Nothing was pushed.',
      'pre-commit hook failed',
      'lint: 2 problems',
    ])
    expect(changed).toBe(0)
    // The message is still there for the next try.
    expect($<HTMLTextAreaElement>('.f-commit-box textarea')!.value).toBe('Fix')
  })

  it('a commit that is refused leaves what was written in Ship’s own form', async () => {
    happy()
    engine.answers['repo.read'] = state({ branch: 'feature', defaultBranch: 'main' })
    engine.answers['repo.commit'] = () => ({ error: 'pre-commit hook failed' })
    await draw(changes())
    await settle()
    await type($<HTMLTextAreaElement>('.f-commit-box textarea')!, 'Fix')
    await click(button('Ship'))
    await type($<HTMLTextAreaElement>('.f-commit-form textarea')!, 'Fix the login for good')
    await click($('button[aria-label="Commit, push and open a pull request"][data-ink]'))
    await settle()
    expect($<HTMLTextAreaElement>('.f-commit-box textarea')!.value).toBe('Fix the login for good')
  })

  it('without a remote it commits and says there is nowhere to push', async () => {
    happy()
    // A folder without a remote: the server says no GitHub, and no default branch.
    engine.answers['repo.read'] = state({ branch: 'feature', github: 'no-github' })
    engine.answers['repo.push'] = () => ({ error: 'This checkout has no remote to push to.' })
    await draw(changes())
    await settle()
    await type($<HTMLTextAreaElement>('.f-commit-box textarea')!, 'Fix')
    await click(button('Ship'))
    await click($('button[aria-label="Commit, push and open a pull request"][data-ink]'))
    await settle()
    expect($('[role=alert]')).toBeNull()
    expect($('.f-commit-done')?.textContent).toBe(
      'Committed. This repository has no remote, so there is nowhere to push.',
    )
    expect(changed).toBe(1)
  })

  it('waits while the chat’s turn runs', async () => {
    chats.current = 'th-1'
    chats.summary = { id: 'th-1', cwd: 'E:/work/app', state: 'running' }
    await draw(changes())
    await settle()
    expect(button('Ship')?.disabled).toBe(true)
    expect($('.f-commit-note')?.textContent).toBe('Wait until the chat finishes its turn.')
  })

  it('is not offered without a branch or without changes', async () => {
    engine.answers['repo.read'] = state({})
    await draw({ ...changes(), branch: null })
    await settle()
    expect(button('Ship')).toBeUndefined()
    engine.answers['repo.read'] = state({
      branch: 'feature',
      push: { ahead: 1, upstream: 'origin/feature' },
    })
    await draw(changes([]))
    await settle()
    expect(button('Ship')).toBeUndefined()
  })
})

describe('the foot of a folder whose chat is off the card', () => {
  const box = () => $<HTMLTextAreaElement>('.f-commit-box textarea')!
  /** Another folder's chat comes on the card, or the panel closes. */
  const leave = () => act(async () => root.render(null))
  const back = async (data = changes()) => {
    await draw(data)
    await settle()
  }
  /** An answer that comes when it is let. */
  const held = (type: string) => {
    let answer: (value: Partial<HostMessage>) => void = () => {}
    engine.answers[type] = () => new Promise((resolve) => (answer = resolve))
    return (value: Partial<HostMessage>) => act(async () => answer(value))
  }

  it('keeps a typed message, over a restart too, until it is committed', async () => {
    engine.answers['repo.commit'] = () => ({ commit: HASH })
    await back()
    await type(box(), 'Fix the thing\n\nAt length.')
    await leave()
    await back()
    expect(box().value).toBe('Fix the thing\n\nAt length.')
    await leave()
    forgetFeet()
    await back()
    expect(box().value).toBe('Fix the thing\n\nAt length.')
    await click(button('Commit 3 files'))
    await settle()
    await leave()
    forgetFeet()
    await back()
    expect(box().value).toBe('')
  })

  it('keeps a drafted message only for the changes it is about', async () => {
    engine.answers['repo.draft'] = () => ({ message: 'fix: keep the thing' })
    await back()
    await click(button('Draft'))
    await settle()
    await leave()
    await back()
    expect(box().value).toBe('fix: keep the thing')
    await leave()
    await back(changes([change('other.ts')]))
    expect(box().value).toBe('')
  })

  it('keeps the pull request’s form and Ship’s', async () => {
    engine.answers['repo.read'] = state({ branch: 'feature', create: { branch: 'feature' } })
    await back()
    await click(button('Create PR'))
    await type($<HTMLInputElement>('.f-commit-title')!, 'A title')
    await type($<HTMLTextAreaElement>('.f-commit-form textarea')!, 'And why')
    await leave()
    forgetFeet()
    await back()
    expect($<HTMLInputElement>('.f-commit-title')!.value).toBe('A title')
    expect($<HTMLTextAreaElement>('.f-commit-form textarea')!.value).toBe('And why')
    await click(button('Cancel'))
    await click(button('Ship'))
    await settle()
    await type($<HTMLTextAreaElement>('.f-commit-form textarea')!, 'Ship this')
    await leave()
    await back()
    expect($<HTMLTextAreaElement>('.f-commit-form textarea')!.value).toBe('Ship this')
  })

  it('says on return what failed meanwhile, once', async () => {
    engine.answers['repo.read'] = state({
      branch: 'feature',
      push: { ahead: 1, upstream: 'origin/feature' },
    })
    const answer = held('repo.push')
    await back()
    await click(button(/^Push/))
    await leave()
    await back()
    // Still under way: it isn't started twice.
    expect(button(/^Push/)?.disabled).toBe(true)
    await leave()
    await answer({ error: 'The remote hung up.' })
    await settle()
    await back()
    expect($('[role=alert]')?.textContent).toBe('The remote hung up.')
    expect(button(/^Push/)?.disabled).toBe(false)
    await leave()
    await settle()
    await back()
    expect($('[role=alert]')).toBeNull()
  })

  it('opens the pull request’s page only for who is still there', async () => {
    engine.answers['repo.read'] = state({ branch: 'feature', create: { branch: 'feature' } })
    const answer = held('repo.pr')
    const asked: unknown[] = []
    const stop = onPullRequestAsk(() => asked.push(true))
    await back()
    await click(button('Create PR'))
    await type($<HTMLInputElement>('.f-commit-title')!, 'A title')
    await click($('.f-commit-form button[aria-label="Create"]'))
    await leave()
    await settle()
    await answer({ pr: { repo: 'owner/app', number: 12, url: 'https://x.test/12' } } as never)
    await settle()
    expect(asked).toHaveLength(0)
    await back()
    expect($('.f-commit-done')?.textContent).toBe('Opened pull request #12Show')
    expect($('.f-commit-form')).toBeNull()
    stop()
  })

  it('ships to the end, and says what came of it', async () => {
    engine.answers['repo.read'] = state({ branch: 'feature', defaultBranch: 'main' })
    engine.answers['repo.push'] = () => ({ error: 'The remote hung up.' })
    const answer = held('repo.commit')
    await back()
    await type(box(), 'Fix')
    await click(button('Ship'))
    await click($('button[aria-label="Commit, push and open a pull request"][data-ink]'))
    await leave()
    await back()
    expect($('.f-ship-steps li[data-state=run]')?.textContent).toBe('Commit')
    await leave()
    await answer({ commit: HASH, branch: 'feature' } as never)
    await settle()
    await back()
    expect([...$('[role=alert]')!.children].map((one) => one.textContent)).toEqual([
      'Committed, but the push didn’t go through.',
      'The remote hung up.',
    ])
    expect(box().value).toBe('')
  })
})

describe('one folder in the Changes of two window tabs', () => {
  type Box = { data?: Changes; active?: boolean; upToDate?: boolean }
  /** The first tab's box, and the second's, which is in front unless it says otherwise. */
  const drawTwo = async (first: Box | null, second: Box | null = {}) => {
    const box = (key: string, { data = changes(), active = true, upToDate = active }: Box) => (
      <div key={key} data-tab={key}>
        <CommitBox
          path="E:/work/app"
          changes={data}
          active={active}
          upToDate={upToDate}
          onChanged={() => {}}
        />
      </div>
    )
    await act(async () =>
      root.render([first && box('first', first), second && box('second', second)]),
    )
    await settle()
  }
  const inFront = (selector: string) => $(`[data-tab=second] ${selector}`)
  const field = () => $<HTMLTextAreaElement>('[data-tab=second] textarea')!
  const old = changes([change('old.ts')])

  it('keeps a drafted message though the tab behind has an older list', async () => {
    engine.answers['repo.draft'] = () => ({ message: 'fix: keep the thing' })
    await drawTwo({ data: old, active: false })
    await click(inFront('button[aria-label="Draft a message"]'))
    await settle()
    expect(field().value).toBe('fix: keep the thing')
    // The first tab comes to the front: its list is the old one until it is read again.
    await drawTwo({ data: old, upToDate: false }, { active: false })
    expect(field().value).toBe('fix: keep the thing')
    await drawTwo({}, { active: false })
    expect(field().value).toBe('fix: keep the thing')
    await drawTwo({ data: old }, { active: false })
    expect(field().value).toBe('')
  })

  it('has one message drafted as Ship opens, by the tab in front', async () => {
    engine.answers['repo.draft'] = () => ({ message: 'fix: keep the thing' })
    await drawTwo({ active: false })
    await click(inFront('button[aria-label="Commit, push and open a pull request"]'))
    await settle()
    expect(engine.sent.filter((one) => one.type === 'repo.draft')).toHaveLength(1)
    expect(field().value).toBe('fix: keep the thing')
    expect(document.activeElement).toBe(field())
  })

  it('says what failed while another tool was in front, also after a chat elsewhere', async () => {
    engine.answers['repo.read'] = state({
      branch: 'feature',
      push: { ahead: 1, upstream: 'origin/feature' },
    })
    let refuse = () => {}
    engine.answers['repo.push'] = () =>
      new Promise((resolve) => (refuse = () => resolve({ error: 'The remote hung up.' })))
    const alert = () => inFront('[role=alert]')?.textContent
    await drawTwo(null)
    for (const again of [false, true]) {
      await click(button(/^Push/))
      await drawTwo(null, { active: false })
      await act(async () => refuse())
      await settle()
      await drawTwo(null, null)
      await drawTwo(null, { active: false })
      await drawTwo(null)
      expect(alert(), `asked again: ${again}`).toBe('The remote hung up.')
    }
    // Read now: another tool in front changes nothing, a chat of another folder ends it.
    await drawTwo(null, { active: false })
    await drawTwo(null)
    expect(alert()).toBe('The remote hung up.')
    await drawTwo(null, null)
    await drawTwo(null)
    expect(alert()).toBeUndefined()
  })

  it('goes on saying what failed, and opens its pull request, once the other tab is closed', async () => {
    engine.answers['repo.read'] = state({ branch: 'feature', create: { branch: 'feature' } })
    engine.answers['repo.commit'] = () => ({ error: 'There is nothing to commit.' })
    engine.answers['repo.pr'] = () => ({
      pr: { repo: 'owner/app', number: 12, url: 'https://x.test/12' },
    })
    const asked: unknown[] = []
    const stop = onPullRequestAsk(() => asked.push(true))
    await drawTwo({ active: false })
    await type(field(), 'Fix')
    await press(field(), 'Enter', { ctrlKey: true })
    await settle()
    await drawTwo(null)
    expect(inFront('[role=alert]')?.textContent).toBe('There is nothing to commit.')
    await click(button('Create PR'))
    await type($<HTMLInputElement>('.f-commit-title')!, 'A title')
    await click($('.f-commit-form button[aria-label="Create"]'))
    await settle()
    expect(asked).toHaveLength(1)
    stop()
  })
})

describe('a commit or push that takes long', () => {
  beforeEach(() => void vi.useFakeTimers())
  afterEach(() => void vi.useRealTimers())
  const tick = (ms: number) => act(async () => vi.advanceTimersByTimeAsync(ms))

  it('can be stopped after a few seconds', async () => {
    let answer: (value: Partial<HostMessage>) => void = () => {}
    engine.answers['repo.commit'] = () => new Promise((resolve) => (answer = resolve))
    await draw(changes())
    await tick(0)
    await type($<HTMLTextAreaElement>('.f-commit-box textarea')!, 'Fix')
    await click(button('Commit 3 files'))
    await tick(1000)
    expect(button('Stop')).toBeUndefined()
    await tick(5000)
    expect($('.f-commit-done')?.textContent).toBe('Still committing…Stop')
    await click(button('Stop'))
    expect(engine.sent.at(-1)).toEqual({ type: 'repo.stop', path: 'E:/work/app' })
    expect(button('Stop')?.disabled).toBe(true)
    await act(async () => answer({ error: 'Stopped.' }))
    await tick(0)
    expect(button('Stop')).toBeUndefined()
    expect($('[role=alert]')?.textContent).toBe('Stopped.')
    expect($<HTMLTextAreaElement>('.f-commit-box textarea')!.value).toBe('Fix')
  })
})
