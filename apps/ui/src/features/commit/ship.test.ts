import type { ClientMessage, HostMessage, RepoState } from '@yolren/contracts'
import { describe, expect, it } from 'vitest'
import {
  branchFrom,
  branchProblem,
  onDefaultBranch,
  pullRequestOf,
  ship,
  shipSummary,
  SHIP_WORDS,
  type ShipStep,
} from './ship'

const HASH = 'a'.repeat(40)
const PLACE = { path: 'E:/work/app', inChat: 'th-1' }
const PR = { repo: 'owner/app', number: 7, url: 'https://github.com/owner/app/pull/7' }

type Answer = Omit<HostMessage, 'id' | 'type'> & Record<string, unknown>
type Answers = Partial<Record<ClientMessage['type'], (message: ClientMessage) => Answer>>

/** The engine as a table: each `repo.*` message answered from `answers`, every one kept. */
function engine(answers: Answers) {
  const sent: ClientMessage[] = []
  let n = 0
  const ask = (<K extends HostMessage['type']>(make: (id: string) => ClientMessage, reply: K) => {
    const message = make(`m${++n}`)
    sent.push(message)
    const answer = answers[message.type]
    if (!answer) throw new Error(`unexpected ${message.type}`)
    return Promise.resolve({ type: reply, id: (message as { id: string }).id, ...answer(message) })
  }) as Parameters<typeof ship>[2]
  return { ask, sent, types: () => sent.map((one) => one.type) }
}

const pushedState = (over: RepoState = {}): Answer => ({
  state: { branch: 'fix-login', create: { branch: 'fix-login', base: 'main' }, ...over },
})

const happy: Answers = {
  'repo.branch': (m) => ({ branch: (m as { branch: string }).branch }),
  'repo.commit': () => ({ commit: HASH, branch: 'fix-login' }),
  'repo.push': () => ({ branch: 'fix-login', remote: 'origin' }),
  'repo.read': () => pushedState(),
  'repo.pr': () => ({ pr: PR }),
}

describe('ship: commit, push and open a pull request', () => {
  it('starts a branch, commits, pushes and opens the pull request into the default branch', async () => {
    const { ask, sent, types } = engine(happy)
    const steps: ShipStep[] = []
    const result = await ship(
      { branch: ' fix-login ', message: 'fix: keep the login\n\nWhy it broke.', draft: true },
      PLACE,
      ask,
      (step) => steps.push(step),
    )
    expect(types()).toEqual(['repo.branch', 'repo.commit', 'repo.push', 'repo.read', 'repo.pr'])
    expect(steps).toEqual(['branch', 'commit', 'push', 'pr'])
    expect(sent[0]).toMatchObject({ ...PLACE, branch: 'fix-login' })
    expect(sent[1]).toMatchObject({ ...PLACE, message: 'fix: keep the login\n\nWhy it broke.' })
    // GitHub is asked again after the push: the branch is new there.
    expect(sent[3]).toMatchObject({ ...PLACE, fresh: true })
    expect(sent[4]).toMatchObject({
      ...PLACE,
      title: 'fix: keep the login',
      body: 'Why it broke.',
      draft: true,
      base: 'main',
    })
    expect(result).toEqual({
      done: ['branch', 'commit', 'push', 'pr'],
      commit: HASH,
      branch: 'fix-login',
      remote: 'origin',
      pr: PR,
      base: 'main',
    })
    expect(shipSummary(result)).toBe('Shipped: pull request #7 is open.')
  })

  it('sends a fork’s pull request where the form said, whatever a later read says', async () => {
    const PLAN = { message: 'fix', draft: false }
    const told = engine(happy)
    const result = await ship({ ...PLAN, into: { repo: 'org/app', base: 'next' } }, PLACE, told.ask)
    expect(told.sent.at(-1)).toMatchObject({ type: 'repo.pr', repo: 'org/app', base: 'next' })
    expect(result.base).toBe('next')
    // The form didn't know of it: it names no other repository, and the server opens nothing.
    const refused = 'This pull request would go to org/app, not to owner/app.'
    const late = engine({
      ...happy,
      'repo.read': () =>
        pushedState({
          create: { branch: 'fix-login', base: 'next' },
          into: { repo: 'org/app', base: 'next' },
        }),
      'repo.pr': () => ({ error: refused }),
    })
    expect(await ship(PLAN, PLACE, late.ask)).toMatchObject({
      done: ['commit', 'push'],
      failed: { step: 'pr', error: refused },
    })
    expect(late.sent.at(-1)).not.toHaveProperty('repo')
  })

  it('on a branch of its own it starts no branch', async () => {
    const { ask, types } = engine(happy)
    const result = await ship({ message: 'feat: x', draft: false }, PLACE, ask)
    expect(types()).toEqual(['repo.commit', 'repo.push', 'repo.read', 'repo.pr'])
    expect(result.done).toEqual(['commit', 'push', 'pr'])
  })

  it('commits only the files that were chosen, and says nothing of files when all go', async () => {
    const some = engine(happy)
    await ship({ message: 'm', draft: false, files: ['a.ts', 'b.ts'] }, PLACE, some.ask)
    expect(some.sent[0]).toMatchObject({ type: 'repo.commit', files: ['a.ts', 'b.ts'] })
    const every = engine(happy)
    await ship({ message: 'm', draft: false }, PLACE, every.ask)
    expect(every.sent[0]).not.toHaveProperty('files')
  })

  it('a branch that can’t be started stops everything before the commit', async () => {
    const { ask, types } = engine({
      ...happy,
      'repo.branch': () => ({ error: 'A branch named fix-login already exists.' }),
    })
    const result = await ship({ branch: 'fix-login', message: 'm', draft: false }, PLACE, ask)
    expect(types()).toEqual(['repo.branch'])
    expect(result).toEqual({
      done: [],
      failed: { step: 'branch', error: 'A branch named fix-login already exists.' },
    })
    expect(shipSummary(result)).toBe(SHIP_WORDS.failed('branch'))
  })

  it('a hook that refuses the commit: its output, and nothing pushed', async () => {
    const hook = 'lint-staged failed\nsrc/a.ts: 2 problems'
    const { ask, types } = engine({ ...happy, 'repo.commit': () => ({ error: hook }) })
    const result = await ship({ message: 'm', draft: false }, PLACE, ask)
    expect(types()).toEqual(['repo.commit'])
    expect(result.failed).toEqual({ step: 'commit', error: hook })
    expect(shipSummary(result)).toBe('The commit didn’t go through. Nothing was pushed.')
  })

  it('nothing to commit stops at the commit', async () => {
    const { ask } = engine({
      ...happy,
      'repo.commit': () => ({ error: 'There is nothing to commit.' }),
    })
    const result = await ship({ message: 'm', draft: false }, PLACE, ask)
    expect(result.failed).toEqual({ step: 'commit', error: 'There is nothing to commit.' })
  })

  it('a rejected push keeps the commit and says the push failed', async () => {
    const rejected =
      'origin has commits this branch does not have. Pull them first, then push again.'
    const { ask, types } = engine({ ...happy, 'repo.push': () => ({ error: rejected }) })
    const result = await ship({ message: 'm', draft: false }, PLACE, ask)
    expect(types()).toEqual(['repo.commit', 'repo.push'])
    expect(result).toMatchObject({
      done: ['commit'],
      commit: HASH,
      failed: { step: 'push', error: rejected },
    })
    expect(shipSummary(result)).toBe('Committed, but the push didn’t go through.')
  })

  it('no remote: it commits and says there is nowhere to push', async () => {
    const { ask } = engine({
      ...happy,
      'repo.push': () => ({ error: 'This checkout has no remote to push to.' }),
    })
    const result = await ship({ message: 'm', draft: false }, PLACE, ask)
    expect(result).toMatchObject({ done: ['commit'], stopped: 'no-remote' })
    expect(result.failed).toBeUndefined()
    expect(shipSummary(result)).toBe(SHIP_WORDS.stopped['no-remote'])
  })

  it.each([
    ['signed-out', 'Sign in to GitHub in Settings'],
    ['no-gh', 'Install the GitHub CLI'],
    ['no-github', 'isn’t on GitHub'],
  ] as const)('GitHub %s: committed and pushed, and says what to do', async (github, words) => {
    const { ask, types } = engine({
      ...happy,
      'repo.read': () => ({ state: { branch: 'fix-login', github } }),
    })
    const result = await ship({ message: 'm', draft: false }, PLACE, ask)
    expect(types()).toEqual(['repo.commit', 'repo.push', 'repo.read'])
    expect(result).toMatchObject({ done: ['commit', 'push'], stopped: github })
    expect(shipSummary(result)).toContain(words)
  })

  it('a branch that already has an open pull request: the push goes to it, no second one', async () => {
    const { ask, types } = engine({
      ...happy,
      'repo.read': () =>
        pushedState({
          create: undefined,
          pr: { ...PR, title: 't', state: 'open', checks: '', branch: 'fix-login' },
        }),
    })
    const result = await ship({ message: 'm', draft: false }, PLACE, ask)
    expect(types()).toEqual(['repo.commit', 'repo.push', 'repo.read'])
    expect(result.pr).toEqual({ ...PR, existing: true })
    expect(shipSummary(result)).toBe('Shipped: pushed to pull request #7.')
  })

  it('a pull request GitHub refuses: committed and pushed stay, the reason shows', async () => {
    const { ask } = engine({
      ...happy,
      'repo.pr': () => ({ error: 'fix-login has no commits that main does not have.' }),
    })
    const result = await ship({ message: 'm', draft: false }, PLACE, ask)
    expect(result).toMatchObject({
      done: ['commit', 'push'],
      failed: { step: 'pr', error: 'fix-login has no commits that main does not have.' },
    })
  })

  it('a branch that can’t open one yet (pushed elsewhere) stops without failing', async () => {
    const { ask } = engine({ ...happy, 'repo.read': () => ({ state: { branch: 'fix-login' } }) })
    expect(await ship({ message: 'm', draft: false }, PLACE, ask)).toMatchObject({
      done: ['commit', 'push'],
      stopped: 'not-ready',
    })
  })
})

describe('the default branch and the new branch’s name', () => {
  it('knows the default branch from git, else leaves any branch first', () => {
    expect(onDefaultBranch('main', { defaultBranch: 'main' })).toBe('main')
    expect(onDefaultBranch('dev', { defaultBranch: 'dev' })).toBe('dev')
    expect(onDefaultBranch('main', { defaultBranch: 'dev' })).toBeUndefined()
    expect(onDefaultBranch('master', {})).toBe('master')
    expect(onDefaultBranch('main', null)).toBe('main')
    // Unknown on GitHub: never pushed straight, whatever its name; without a GitHub remote the
    // usual names still count.
    expect(onDefaultBranch('fix-login', { github: 'no-github' })).toBeUndefined()
    expect(onDefaultBranch('main', { github: 'no-github' })).toBe('main')
    expect(onDefaultBranch('dev', {})).toBe('dev')
    expect(onDefaultBranch('fix-login', {})).toBe('fix-login')
    expect(onDefaultBranch(undefined, {})).toBeUndefined()
  })

  it('names a branch from the chat’s title', () => {
    expect(branchFrom('Fix the login bug')).toBe('fix-the-login-bug')
    expect(branchFrom('  Ünïcode — and “quotes”: v2.6!  ')).toBe('unicode-and-quotes-v2-6')
    expect(branchFrom('a'.repeat(60))).toBe('a'.repeat(48))
    expect(branchFrom(`${'word '.repeat(20)}`).length).toBeLessThanOrEqual(48)
    expect(branchFrom('')).toBe('ship')
    expect(branchFrom(undefined)).toBe('ship')
    expect(branchFrom('???')).toBe('ship')
  })

  it('asks for a name, and never the default branch’s', () => {
    expect(branchProblem('', 'main')).toBe(SHIP_WORDS.noBranch)
    expect(branchProblem('  ', 'main')).toBe(SHIP_WORDS.noBranch)
    expect(branchProblem('main', 'main')).toBe(SHIP_WORDS.sameBranch)
    expect(branchProblem('fix', 'main')).toBeNull()
  })

  it('reads a message as a pull request', () => {
    expect(pullRequestOf('feat: x\r\n\r\nWhy.\nMore.')).toEqual({
      title: 'feat: x',
      body: 'Why.\nMore.',
    })
    expect(pullRequestOf('one line')).toEqual({ title: 'one line', body: '' })
  })
})
