// @vitest-environment happy-dom
// The Pull requests page against a GitHub that remembers what is done to it
// (pr/github.fixture.ts): what the page shows once something changed, here or over there.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  count,
  fakePr,
  github,
  letGo,
  newHead,
  pushTo,
  reset,
  urlOf,
  type FakePr,
} from './pr/github.fixture'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
const proto = HTMLElement.prototype as unknown as Record<string, unknown>
proto['getAnimations'] ??= () => []
proto['animate'] ??= () => ({ finished: Promise.resolve(), cancel: () => {}, finish: () => {} })

const said = vi.hoisted(() => ({ links: [] as string[], chats: [] as unknown[][] }))
vi.mock('./host', async (actual) => ({
  ...(await actual<typeof import('./host')>()),
  ...(await import('./pr/github.fixture')).hostStandIn,
}))
vi.mock('./chat/store', async (actual) => ({
  ...(await actual<typeof import('./chat/store')>()),
  openLink: (url: string) => void said.links.push(url),
  sendMessage: (...args: unknown[]) => {
    said.chats.push(args)
    return 'chat-1'
  },
}))
// The projects the sidebar lists, none of them opened in this window: as after an import.
vi.mock('./workspace', async (actual) => {
  const real = await actual<typeof import('./workspace')>()
  const { github } = await import('./pr/github.fixture')
  return { ...real, projectFolders: () => [...github.folders.keys()] }
})
vi.mock('./running', () => ({ drawRunning: () => () => {} }))
vi.mock('./Tip', () => ({ Tip: () => null }))

const { PullRequests } = await import('./PullRequests')
const { setGitHubPrefs, switchGitHub } = await import('./connect')
const { askPullRequest } = await import('./features/commit/ask')
const { RUNNING_MS, SOON_MS, STILL_MS } = await import('./pr/pace')

const MINUTE = 60_000
let clock = Date.parse('2026-12-20T08:00:00Z')
let root: Root
let place: HTMLElement

/** Lets everything asked be answered, and `ms` pass. */
const settle = (ms = 0) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)))
/** `active`: the page is in front; else it stays mounted behind another. */
const draw = async (active = true) => {
  await act(async () =>
    root.render(<PullRequests active={active} onChat={() => {}} onSettings={() => {}} />),
  )
  await settle(1)
}
const $ = <T extends Element = HTMLElement>(selector: string) => place.querySelector<T>(selector)
const button = (words: string) =>
  [...place.querySelectorAll('button')].find(
    (one) => one.textContent?.trim() === words || one.getAttribute('aria-label') === words,
  )
const click = async (target: Element | null | undefined) => {
  expect(target).toBeTruthy()
  await act(async () => (target as HTMLElement).click())
  await settle(1)
}
async function type(text: string) {
  const field = $<HTMLTextAreaElement>('textarea')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, text)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
const field = () => $<HTMLTextAreaElement>('textarea')?.value
/** The keyboard, where the focus is. */
const key = async (name: string) => {
  await act(async () => {
    document.activeElement!.dispatchEvent(
      new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true }),
    )
  })
  await settle(50)
}
/** What stands under a group's name: its rows, and the first review's band. */
const under = (name: string) =>
  [...place.querySelectorAll('.yl-prs__group')]
    .filter((group) => group.querySelector('.yl-cgroup__name')?.textContent === name)
    .flatMap((group) => [...group.querySelectorAll('.yl-pr__title, .yl-prlead__title')])
    .map((title) => title.textContent)
const row = (pr: FakePr) => $(`[data-url="${urlOf(pr)}"]`)
const openRow = async (pr: FakePr) => {
  await click(row(pr))
  expect(title()).toBe(pr.title)
}
const title = () => (up() ? ($('.yl-prs__pane .yl-prd__title')?.textContent ?? null) : null)
const chip = () => $('.yl-prs__pane .yl-prd__chip')?.textContent?.trim()
const notice = () => $('.yl-prs__notice')?.textContent
/** A pull request's page is up. */
const up = () => $('.yl-prs')!.hasAttribute('data-detail')
const focusWindow = async () => {
  await act(async () => void window.dispatchEvent(new Event('focus')))
  await settle(1)
}

beforeEach(async () => {
  vi.useFakeTimers()
  // Long after the last test: what the page kept from it is old.
  vi.setSystemTime((clock += 60 * MINUTE))
  reset()
  said.links = []
  said.chats = []
  setGitHubPrefs({ drafts: true, onlyOpened: false })
  place = document.createElement('div')
  // Menus open in the shell.
  place.className = 'nd'
  document.body.append(place)
  root = createRoot(place)
})
afterEach(async () => {
  await act(async () => root.unmount())
  place.remove()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('an empty list', () => {
  it('says when there are open ones that the person’s own settings hide', async () => {
    fakePr({ number: 1, draft: true })
    await draw()
    expect(place.textContent).not.toContain('Nothing')
    await act(async () => setGitHubPrefs({ drafts: false }))
    expect(place.textContent).toContain('One that is open is hidden by your GitHub settings.')
    expect(place.textContent).not.toContain('Nothing of yours is open')
  })

  it('says that nothing is open when nothing is', async () => {
    await draw()
    expect(place.textContent).toContain('Nothing of yours is open')
  })
})

describe('whose review it waits for', () => {
  it.each([
    [['you'], 'Waiting for your review', 'You were asked'],
    [['mara'], 'Waiting for a review', 'mara was asked'],
    [['mara', 'you'], 'Waiting for your review', 'You and mara were asked'],
    [['mara', 'jon', 'kim'], 'Waiting for a review', 'mara, jon and kim were asked'],
  ])('says it for %j', async (requested, title, detail) => {
    // The list has your own, and those you are asked about.
    const pr = fakePr({ number: 1, author: requested.includes('you') ? 'lea' : 'you', requested })
    await draw()
    await click(row(pr))
    expect(place.textContent).toContain(title)
    expect(place.textContent).toContain(detail)
  })

  // GitHub gives your own login there, never the word "you".
  it.each([
    [{ requested: ['mara', 'ann-dev'] }, 'Waiting for your reviewYou and mara were asked'],
    [{ reviews: [{ who: 'ann-dev', state: 'changes' as const }] }, 'Changes askedBy you'],
  ])('knows you by the name you have on GitHub: %j', async (over, words) => {
    github.login = 'ann-dev'
    const pr = fakePr({ number: 1, author: 'lea', ...over })
    await draw()
    await click(row(pr))
    expect(place.textContent).toContain(words)
  })
})

describe('a pull request’s page, once the list no longer has it', () => {
  it.each([
    ['commented', 'Commented'],
    ['dismissed', 'Review dismissed'],
  ] as const)(
    'shows a %s review even without an approval or a request for changes',
    async (state, label) => {
      const pr = fakePr({ number: 1, reviews: [{ who: 'mara', state }] })
      await draw()
      await openRow(pr)
      expect(place.textContent).toContain(label)
      expect(place.textContent).not.toContain('No reviews yet')
    },
  )
  it('stays after your review, which takes the request away, and the list still has it', async () => {
    const pr = fakePr({ number: 1, author: 'mara', requested: ['you'] })
    await draw()
    expect(under('Needs your review')).toEqual(['Change 1'])
    await openRow(pr)
    await click(button('Approve'))
    expect(pr.reviews).toEqual([{ who: 'you', state: 'approved', commit: pr.head }])
    expect(title()).toBe('Change 1')
    expect(notice()).toBe('Pull request approved')
    await click(button('Pull requests'))
    expect(under('Reviewed by you')).toEqual(['Change 1'])
    await openRow(pr)
  })

  it('stays once a teammate’s is merged, and says that it is', async () => {
    const pr = fakePr({ number: 1, author: 'mara', requested: ['you'] })
    await draw()
    await openRow(pr)
    await click(button('Merge'))
    await click($('.yl-cm__btn--ink'))
    expect(pr.state).toBe('merged')
    expect(title()).toBe('Change 1')
    expect(chip()).toBe('Merged')
    await click(button('Pull requests'))
    expect(up()).toBe(false)
  })

  it('stays when someone else merges it while the window is in the back', async () => {
    const pr = fakePr({ number: 1, author: 'mara', requested: ['you'] })
    await draw()
    await openRow(pr)
    pr.state = 'merged'
    pr.updated = Date.now()
    await settle(2 * MINUTE)
    await focusWindow()
    expect(title()).toBe('Change 1')
    expect(chip()).toBe('Merged')
  })

  it('stays when it becomes a draft and drafts are left out of the list', async () => {
    setGitHubPrefs({ drafts: false })
    const pr = fakePr({ number: 1 })
    await draw()
    await openRow(pr)
    await click(button('More'))
    await click(
      [...document.querySelectorAll('[role="option"]')].find((one) =>
        one.textContent?.includes('Convert to draft'),
      ),
    )
    expect(pr.draft).toBe(true)
    expect(title()).toBe('Change 1')
    expect(chip()).toBe('Draft')
  })

  it('has its place in the list only while it is in it', async () => {
    const pr = fakePr({ number: 1, author: 'mara', requested: ['you'] })
    fakePr({ number: 2 })
    await draw()
    await openRow(pr)
    expect($('.yl-prd__place')?.textContent).toBe('1 of 2')
    pr.state = 'closed'
    await settle(2 * MINUTE)
    await focusWindow()
    expect($('.yl-prd__place')?.textContent ?? '').toBe('')
    expect((button('Next pull request') as HTMLButtonElement).disabled).toBe(true)
  })

  it('hears Escape, J and K as soon as it is up', async () => {
    const first = fakePr({ number: 1 })
    fakePr({ number: 2 })
    await draw()
    await openRow(first)
    await key('j')
    expect(title()).toBe('Change 2')
    await key('k')
    expect(title()).toBe('Change 1')
    await key('Escape')
    expect(up()).toBe(false)
  })

  it('reads one you step past and back to, though its answer came in between', async () => {
    const first = fakePr({ number: 1, body: 'What it does.' })
    fakePr({ number: 2 })
    await draw()
    // It changed since the list was read.
    pushTo(first)
    github.hold = 'prs.detail'
    await openRow(first)
    await key('j')
    letGo()
    await settle(1)
    await key('k')
    expect(title()).toBe('Change 1')
    expect($('.yl-prs__pane')?.textContent).toContain('What it does.')
  })
})

describe('a list that couldn’t be read again', () => {
  it('leaves the page and what is typed on it alone, and says so once', async () => {
    // A number of its own: what is typed here is never sent, and is kept.
    const pr = fakePr({ number: 11, author: 'mara', requested: ['you'] })
    await draw()
    await openRow(pr)
    await type('This needs a test for the empty case.')
    github.down = true
    await settle(2 * MINUTE)
    await focusWindow()
    expect(title()).toBe('Change 11')
    expect(field()).toBe('This needs a test for the empty case.')
    expect(notice()).toContain('network is unreachable')
    await settle(10_000)
    expect(notice()).toBeUndefined()
    await focusWindow()
    expect(notice()).toBeUndefined()
    // It is asked again as soon as the window comes back, not a minute later.
    github.down = false
    const before = count('prs.list')
    await focusWindow()
    expect(count('prs.list')).toBe(before + 1)
  })

  it('leaves the list there', async () => {
    fakePr({ number: 1 })
    await draw()
    github.down = true
    await click(button('Refresh'))
    expect(under('Yours')).toEqual(['Change 1'])
    expect(notice()).toContain('network is unreachable')
  })

  it('says why when there was none before', async () => {
    github.down = true
    // Another account: what is known of the last one says nothing about it.
    await switchGitHub('you')
    await draw()
    expect($('.yl-prs__askcard')?.textContent).toContain('network is unreachable')
    github.down = false
    fakePr({ number: 1 })
    await click(button('Try again'))
    expect(under('Yours')).toEqual(['Change 1'])
  })
})

describe('what you type about a pull request', () => {
  it('is there again when you come back to it, until it is sent', async () => {
    const pr = fakePr({ number: 1, author: 'mara', requested: ['you'] })
    fakePr({ number: 2 })
    await draw()
    await openRow(pr)
    await type('Half a thought')
    await key('Escape')
    await openRow(github.prs[1]!)
    expect(field()).toBe('')
    await click(button('Pull requests'))
    await openRow(pr)
    expect(field()).toBe('Half a thought')
    await click(button('Request changes'))
    expect(pr.reviews).toEqual([{ who: 'you', state: 'changes', commit: pr.head }])
    expect(field()).toBe('')
  })
})

describe('a page left open', () => {
  const words = () => $('.yl-prs__pane')?.textContent ?? ''
  const build = (state: 'pending' | 'passing') => [{ name: 'build', state }]
  const see = async (state: 'hidden' | 'visible') => {
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue(state)
    await act(async () => void document.dispatchEvent(new Event('visibilitychange')))
    await settle(1)
  }

  it('sees its checks end, though nothing in the list says it changed', async () => {
    const pr = fakePr({ number: 1, merge: 'BLOCKED', checks: build('pending') })
    await draw()
    await openRow(pr)
    expect(words()).toContain('Checks are running')
    expect(button('Merge when ready')).toBeTruthy()
    pr.checks = build('passing')
    pr.merge = 'CLEAN'
    await settle(RUNNING_MS)
    expect(words()).toContain('All checks passed')
    expect(button('Merge when ready')).toBeUndefined()
    expect(button('Merge')).toBeTruthy()
    // Opened again later, it doesn't start from the old answer either.
    await click(button('Pull requests'))
    pr.checks = build('pending')
    await openRow(pr)
    expect(words()).toContain('Checks are running')
  })

  it('sees within seconds whether it conflicts', async () => {
    const pr = fakePr({ number: 1, mergeable: 'unknown', merge: 'UNKNOWN' })
    await draw()
    await openRow(pr)
    expect(words()).toContain('Checking for conflicts')
    pr.mergeable = 'conflicts'
    pr.merge = 'DIRTY'
    await settle(SOON_MS)
    expect(words()).toContain('Has conflicts')
  })

  it('asks nothing while the window is hidden, and at once when it is back', async () => {
    const pr = fakePr({ number: 1, checks: build('pending') })
    await draw()
    await openRow(pr)
    await see('hidden')
    const before = github.sent.length
    pr.checks = build('passing')
    await settle(10 * MINUTE)
    expect(github.sent.length).toBe(before)
    await see('visible')
    expect(words()).toContain('All checks passed')
  })

  it('asks nothing behind another page, and at once when it is in front again', async () => {
    const pr = fakePr({ number: 1, checks: build('pending') })
    await draw()
    await openRow(pr)
    await draw(false)
    const asked = () => github.sent.filter((one) => /^prs?\./.test(one.type)).length
    const before = asked()
    pr.checks = build('passing')
    await settle(10 * MINUTE)
    await focusWindow()
    expect(asked()).toBe(before)
    await draw()
    expect(title()).toBe('Change 1')
    expect(words()).toContain('All checks passed')
  })

  it('asks no more once it is merged, or left', async () => {
    const pr = fakePr({ number: 1, checks: build('passing') })
    await draw()
    await openRow(pr)
    await click(button('Merge'))
    await click($('.yl-cm__btn--ink'))
    await settle(RUNNING_MS)
    const merged = count('prs.detail')
    await settle(30 * MINUTE)
    expect(count('prs.detail')).toBe(merged)

    const other = fakePr({ number: 2, checks: build('pending') })
    await click(button('Pull requests'))
    await click(button('Refresh'))
    await openRow(other)
    await click(button('Pull requests'))
    const left = count('prs.detail')
    await settle(5 * MINUTE)
    expect(count('prs.detail')).toBe(left)
  })

  it('asks less and less while GitHub does not answer, and keeps what it knows', async () => {
    const pr = fakePr({ number: 1, checks: build('pending') })
    await draw()
    await openRow(pr)
    const before = count('prs.detail')
    github.down = true
    await settle(10 * MINUTE)
    expect(count('prs.detail') - before).toBeLessThan(6)
    expect(words()).toContain('Checks are running')
    expect(button('Merge')).toBeTruthy()
    github.down = false
    pr.checks = build('passing')
    await settle(5 * MINUTE)
    expect(words()).toContain('All checks passed')
  })

  it('asks again when an answer never came', async () => {
    const pr = fakePr({ number: 1, checks: build('pending') })
    await draw()
    await openRow(pr)
    // The app's host went away with the question.
    github.hold = 'prs.detail'
    await settle(RUNNING_MS)
    expect(github.held).toHaveLength(1)
    github.hold = null
    github.held = []
    pr.checks = build('passing')
    await settle(MINUTE)
    await settle(RUNNING_MS)
    expect(words()).toContain('All checks passed')
  })

  it('never merges commits that came after its question', async () => {
    const pr = fakePr({ number: 1 })
    await draw()
    await openRow(pr)
    await click(button('Merge'))
    pushTo(pr)
    await settle(STILL_MS)
    await click($('.yl-cm__btn--ink'))
    expect(pr.state).toBe('open')
    expect(words()).toContain('Head branch was modified')
    // Asked again, it is about what is there now.
    await click(button('Merge'))
    await click($('.yl-cm__btn--ink'))
    expect(pr.state).toBe('merged')
  })

  it('knows what is there now as soon as GitHub refused the merge', async () => {
    const pr = fakePr({ number: 1 })
    await draw()
    await openRow(pr)
    pushTo(pr)
    pr.mergeable = 'conflicts'
    await click(button('Merge'))
    await click($('.yl-cm__btn--ink'))
    expect(words()).toContain('Head branch was modified')
    expect(words()).toContain('Has conflicts')
    pr.mergeable = 'yes'
    await settle(SOON_MS)
    await click(button('Merge'))
    await click($('.yl-cm__btn--ink'))
    expect(pr.state).toBe('merged')
  })

  const approve = () => click(button('Approve'))

  it('reviews the commit it showed, not one it has not read yet', async () => {
    const pr = fakePr({ number: 1, author: 'mara', requested: ['you'] })
    await draw()
    await openRow(pr)
    const seen = pr.head
    pushTo(pr)
    await approve()
    expect(pr.reviews).toEqual([{ who: 'you', state: 'approved', commit: seen }])
  })

  it('says that commits came in since a review was begun before it sends it', async () => {
    const pr = fakePr({ number: 1, author: 'mara', requested: ['you'] })
    await draw()
    await openRow(pr)
    await type('Good.')
    pushTo(pr)
    await settle(STILL_MS)
    await approve()
    expect(pr.reviews).toEqual([])
    expect(words()).toContain('New commits came in')
    expect(field()).toBe('Good.')
    await approve()
    expect(pr.reviews).toEqual([{ who: 'you', state: 'approved', commit: pr.head }])
  })

  it('says so too about a review kept from an earlier visit', async () => {
    const pr = fakePr({ number: 1, author: 'mara', requested: ['you'] })
    await draw()
    await openRow(pr)
    await type('Half a thought')
    await key('Escape')
    pushTo(pr)
    await settle(5 * MINUTE)
    await openRow(pr)
    expect(field()).toBe('Half a thought')
    await approve()
    expect(pr.reviews).toEqual([])
    expect(words()).toContain('New commits came in')
    await approve()
    expect(pr.reviews).toEqual([{ who: 'you', state: 'approved', commit: pr.head }])
  })

  it('sends a comment whatever came in: it is about no commit', async () => {
    const pr = fakePr({ number: 1, author: 'mara', requested: ['you'] })
    await draw()
    await openRow(pr)
    await type('When does this ship?')
    pushTo(pr)
    await settle(STILL_MS)
    github.refusing = true
    const send = () => click(button('Comment'))
    await send()
    expect(words()).toContain('network is unreachable')
    expect(words()).not.toContain('New commits came in')
    github.refusing = false
    await send()
    expect(pr.comments).toEqual(['When does this ship?'])
  })

  it('can still send a review once its commit is pushed away', async () => {
    const pr = fakePr({ number: 1, author: 'mara', requested: ['you'] })
    await draw()
    await openRow(pr)
    await type('Good.')
    pr.head = newHead()
    await settle(STILL_MS)
    const send = () => click(button('Approve'))
    await send()
    expect(pr.reviews).toEqual([])
    expect(words()).toContain('New commits came in')
    await send()
    expect(pr.reviews).toEqual([{ who: 'you', state: 'approved', commit: pr.head }])
  })

  it('says so at once, not only after it read itself again', async () => {
    const pr = fakePr({ number: 1, author: 'mara', requested: ['you'] })
    await draw()
    await openRow(pr)
    await type('Good.')
    pr.head = newHead()
    const send = () => click(button('Approve'))
    await send()
    expect(words()).toContain('New commits came in')
    expect(field()).toBe('Good.')
    await send()
    expect(pr.reviews).toEqual([{ who: 'you', state: 'approved', commit: pr.head }])
  })
})

describe('the list, left showing', () => {
  it('reads itself again, sooner while checks run', async () => {
    const pr = fakePr({ number: 1, checks: [{ name: 'build', state: 'pending' }] })
    await draw()
    const first = count('prs.list')
    pr.checks = [{ name: 'build', state: 'passing' }]
    await settle(MINUTE)
    expect(count('prs.list')).toBe(first + 1)
    expect(row(pr)?.querySelector('[data-checks="passing"]')).toBeTruthy()
    await settle(4 * MINUTE)
    expect(count('prs.list')).toBe(first + 1)
    await settle(MINUTE)
    expect(count('prs.list')).toBe(first + 2)
  })

  it('rests behind another page, and is read when it is in front again', async () => {
    fakePr({ number: 1, checks: [{ name: 'build', state: 'pending' }] })
    await draw()
    await draw(false)
    const before = count('prs.list')
    await settle(10 * MINUTE)
    await focusWindow()
    expect(count('prs.list')).toBe(before)
    await draw()
    expect(count('prs.list')).toBe(before + 1)
  })
})

describe('one asked for from Changes', () => {
  const ask = async (pr: FakePr) => {
    await act(async () =>
      askPullRequest({
        repo: pr.repo,
        number: pr.number,
        url: urlOf(pr),
        title: pr.title,
        branch: pr.branch,
        draft: pr.draft,
      }),
    )
    await settle(1)
  }

  it('opens though it is nobody’s you know, without waiting for the list', async () => {
    const pr = fakePr({ number: 7, author: 'dependabot', title: 'Bump zod' })
    await draw()
    const lists = count('prs.list')
    await ask(pr)
    expect(title()).toBe('Bump zod')
    expect(chip()).toBe('Open')
    expect(count('prs.list')).toBe(lists)
    await click(button('Pull requests'))
    expect(up()).toBe(false)
  })

  it('opens at once when it was only just made, and is in the list though GitHub’s lags', async () => {
    const pr = fakePr({ number: 8, title: 'Brand new', indexed: false })
    await draw()
    await ask(pr)
    expect(title()).toBe('Brand new')
    await click(button('Pull requests'))
    await click(button('Refresh'))
    expect(under('Yours')).toEqual(['Brand new'])
    pr.indexed = true
    await click(button('Refresh'))
    expect(under('Yours')).toEqual(['Brand new'])
  })

  it('says why when it can’t be read, and leads to it on GitHub', async () => {
    const pr = fakePr({ number: 9, author: 'mara', title: 'Out of reach' })
    await draw()
    github.down = true
    await ask(pr)
    expect(title()).toBe('Out of reach')
    expect($('.yl-prs__pane .yl-prd__error')?.textContent).toContain('network is unreachable')
    await click(button('Open on GitHub'))
    expect(said.links).toEqual([urlOf(pr)])
    // It is tried again while its page is up, and no more once you are back at the list.
    const before = count('prs.detail')
    await settle(RUNNING_MS)
    expect(count('prs.detail')).toBe(before + 1)
    await click(button('Pull requests'))
    await settle(30 * MINUTE)
    expect(count('prs.detail')).toBe(before + 1)
  })
})

describe('everything that can be done on a pull request’s page', () => {
  const words = () => $('.yl-prs__pane')?.textContent ?? ''
  const pick = (label: string) =>
    click(
      [...document.querySelectorAll('[role="option"]')].find((one) =>
        one.textContent?.includes(label),
      ),
    )
  const more = async (label: string) => {
    await click(button('More'))
    await pick(label)
  }
  /** The verb in a menu's question. */
  const confirm = (verb: string) =>
    click(
      [...document.querySelectorAll('.yl-cm__confirm-actions button')].find(
        (one) => one.textContent === verb,
      ),
    )
  /** A row of Details, and what it says. */
  const detail = (label: string) =>
    [...place.querySelectorAll<HTMLElement>('.f-git-detail')]
      .find((one) => one.querySelector('.f-git-detail-label')?.textContent === label)!
      .querySelector<HTMLElement>('.f-git-detail-pick')!
  const value = (label: string) => detail(label).querySelector('.f-git-detail-value')?.textContent

  it('comments', async () => {
    const pr = fakePr({ number: 21 })
    await draw()
    await openRow(pr)
    await type('  Ready from my side.  ')
    await click(button('Comment'))
    expect(pr.comments).toEqual(['Ready from my side.'])
    expect(notice()).toBe('Comment posted')
    expect(field()).toBe('')
    expect(words()).toContain('1 comment')
  })

  it('merges the way that was picked', async () => {
    const pr = fakePr({ number: 21 })
    await draw()
    await openRow(pr)
    await click(button('How it merges: Create a merge commit'))
    await pick('Squash and merge')
    await click(button('Merge'))
    expect(words()).toContain('One commit with all of its changes')
    await click($('.yl-cm__btn--ink'))
    expect(pr.mergedBy).toBe('squash')
    expect(chip()).toBe('Merged')
    // What can no longer be done closes, out of reach.
    expect(button('Merge')?.closest('[inert]')).toBeTruthy()
    await settle(300)
    expect(button('Merge')).toBeUndefined()
  })

  it('merges by itself when ready, and not any more', async () => {
    const pr = fakePr({ number: 21, merge: 'BLOCKED' })
    await draw()
    await openRow(pr)
    await click(button('Merge when ready'))
    expect(pr.autoMerge).toBe('merge')
    expect(pr.state).toBe('open')
    expect(words()).toContain('Merges by itself')
    await click(button('Turn off'))
    expect(pr.autoMerge).toBeUndefined()
    expect(button('Merge when ready')).toBeTruthy()
  })

  it('marks a draft ready, then merges it', async () => {
    const pr = fakePr({ number: 21, draft: true })
    await draw()
    await openRow(pr)
    expect(chip()).toBe('Draft')
    await click(button('Ready for review'))
    expect(pr.draft).toBe(false)
    expect(chip()).toBe('Open')
    expect(button('Merge')).toBeTruthy()
  })

  it('brings a branch up to its base', async () => {
    const pr = fakePr({ number: 21, merge: 'BEHIND' })
    const before = pr.head
    await draw()
    await openRow(pr)
    await click(button('Update branch'))
    expect(pr.head).not.toBe(before)
    expect(button('Merge')).toBeTruthy()
  })

  it('runs its failed checks again', async () => {
    const pr = fakePr({
      number: 21,
      checks: [
        { name: 'build', state: 'failing' },
        { name: 'lint', state: 'passing' },
      ],
    })
    await draw()
    await openRow(pr)
    await more('Run failed checks again')
    expect(pr.checks.map((one) => one.state)).toEqual(['pending', 'passing'])
    expect(words()).toContain('Checks are running')
  })

  it('closes it, and opens it again', async () => {
    const pr = fakePr({ number: 21 })
    await draw()
    await openRow(pr)
    await click(button('More'))
    await click(
      // No dots after it: it asks in place.
      [...document.querySelectorAll('.yl-dd__tray [role="button"]')].find(
        (one) => one.textContent === 'Close pull request',
      ),
    )
    expect(pr.state).toBe('open')
    await confirm('Close')
    expect(pr.state).toBe('closed')
    expect(chip()).toBe('Closed')
    await click(button('Reopen'))
    expect(pr.state).toBe('open')
    expect(chip()).toBe('Open')
    expect(button('Merge')).toBeTruthy()
  })

  it('changes who reviews it, its labels, its milestone and where it goes', async () => {
    const pr = fakePr({ number: 21, requested: ['jules'] })
    await draw()
    await openRow(pr)
    expect(value('Reviewers')).toBe('jules')
    await click(detail('Reviewers'))
    await pick('mara')
    await pick('jules')
    expect(pr.requested).toEqual(['mara'])
    expect(value('Reviewers')).toBe('mara')
    await click(detail('Assignees'))
    await pick('you')
    expect(pr.assignees).toEqual(['you'])
    await click(detail('Labels'))
    await pick('docs')
    expect(pr.labels).toEqual(['docs'])
    await click(detail('Milestone'))
    await pick('v1')
    expect(pr.milestone).toBe('v1')
    expect(value('Milestone')).toBe('v1')
    await click(detail('Milestone'))
    await pick('None')
    expect(pr.milestone).toBeUndefined()
    await click(detail('Into'))
    await pick('next')
    expect(pr.base).toBe('next')
    expect(value('Into')).toBe('next')
    expect($('.yl-prd__by')?.textContent).toContain('next')
  })

  it('offers to fix failing checks on your own pull request in its folder', async () => {
    github.folders.set('/work/app', 'main')
    const pr = fakePr({ number: 21, checks: [{ name: 'build', state: 'failing' }] })
    await draw()
    await openRow(pr)
    await click(button('Fix with agent'))
    expect(said.chats).toHaveLength(1)
    expect(said.chats[0]?.[3]).toBe('/work/app')
    expect(JSON.stringify(said.chats[0])).toContain(urlOf(pr))
    expect(JSON.stringify(said.chats[0])).toContain('checks')
  })

  it('starts a chat about it, in the project’s folder', async () => {
    github.folders.set('/work/app', 'main')
    const pr = fakePr({ number: 21, author: 'mara', requested: ['you'] })
    await draw()
    await openRow(pr)
    expect(button('Fix with agent')).toBeUndefined()
    await click(button('Review with agent'))
    await click(button('Chat about it'))
    expect(said.chats.map((one) => one[3])).toEqual(['/work/app', '/work/app'])
    expect(JSON.stringify(said.chats[0])).toContain(urlOf(pr))
  })

  it('says why something could not be done, and lets it be tried again', async () => {
    const pr = fakePr({ number: 21 })
    await draw()
    await openRow(pr)
    github.refusing = true
    await type('Half a thought')
    await click(button('Comment'))
    expect(words()).toContain('network is unreachable')
    expect(field()).toBe('Half a thought')
    github.refusing = false
    await click(button('Comment'))
    expect(pr.comments).toEqual(['Half a thought'])
    // The words fade as their room closes.
    await settle(300)
    expect(words()).not.toContain('network is unreachable')
  })

  it('has all of it once an answer comes that did not at first', async () => {
    github.refusing = true
    const pr = fakePr({ number: 21 })
    await draw()
    await openRow(pr)
    expect(words()).toContain('network is unreachable')
    expect(field()).toBeUndefined()
    github.refusing = false
    await click(button('Try again'))
    expect(button('Merge')).toBeTruthy()
    expect(field()).toBe('')
    expect(value('Into')).toBe('main')
  })
})

describe('finding one', () => {
  it('goes by its title, number, branch, repository and person', async () => {
    fakePr({ number: 21, title: 'Fix the login', branch: 'login-loop' })
    fakePr({ number: 22, title: 'Bump zod', author: 'mara', requested: ['you'] })
    await draw()
    const search = async (text: string) => {
      const input = $<HTMLInputElement>('.yl-prs__search input')!
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, text)
        input.dispatchEvent(new Event('input', { bubbles: true }))
      })
      return [...place.querySelectorAll('.yl-pr__title')].map((one) => one.textContent)
    }
    expect(await search('LOGIN')).toEqual(['Fix the login'])
    expect(await search('#22')).toEqual(['Bump zod'])
    expect(await search('login-loop')).toEqual(['Fix the login'])
    expect(await search('mara zod')).toEqual(['Bump zod'])
    expect(await search('owner/app')).toHaveLength(2)
    expect(await search('nothing like it')).toEqual([])
    expect($('.yl-prs__side')?.textContent).toContain('Nothing matches your search.')
  })
})

describe('checking one out', () => {
  const APP = '/work/app'

  it('puts its branch into the project’s folder, and says which one', async () => {
    github.folders.set(APP, 'main')
    // A fork's branch gets its owner's name here.
    const pr = fakePr({ number: 1, author: 'mara', branch: 'main', requested: ['you'] })
    await draw()
    await openRow(pr)
    await click(button('Check out'))
    expect(github.folders.get(APP)).toBe('mara/main')
    expect(notice()).toBe('mara/main is checked out in app')
  })

  it('leaves the folder alone while chats work in it, and says so', async () => {
    github.folders.set(APP, 'main')
    const pr = fakePr({ number: 1 })
    await draw()
    await openRow(pr)
    github.working = true
    await click(button('Check out'))
    expect(github.folders.get(APP)).toBe('main')
    expect(notice()).toContain('Chats are still working in this folder')
    // Long enough to be read.
    await settle(6000)
    expect(notice()).toContain('Chats are still working in this folder')
  })

  it('is not offered where the repository is not opened', async () => {
    const pr = fakePr({ number: 1 })
    await draw()
    await openRow(pr)
    expect(button('Check out')).toBeUndefined()
  })
})

describe('another account', () => {
  it('is not shown the last one’s list, however late that comes', async () => {
    fakePr({ number: 1 })
    fakePr({ number: 2, author: 'you-at-work' })
    await draw()
    github.hold = 'prs.list'
    await click(button('Refresh'))
    await act(async () => void (await switchGitHub('you-at-work')))
    await settle(1)
    expect(under('Yours')).toEqual([])
    // The new account's answer first, the old one's after it.
    github.held.reverse()
    letGo()
    await settle(1)
    expect(under('Yours')).toEqual(['Change 2'])
  })
})

describe('the list, read again by itself', () => {
  const point = (type: string) =>
    act(async () => {
      $('.yl-prs__list')!.dispatchEvent(
        new PointerEvent(type, { bubbles: true, relatedTarget: document.body }),
      )
    })
  const twoOfYours = async () => {
    fakePr({ number: 1 })
    const other = fakePr({ number: 2 })
    await draw()
    expect(under('Yours')).toEqual(['Change 1', 'Change 2'])
    return other
  }
  const again = async (pr: FakePr) => {
    pr.updated = Date.now() + 2 * MINUTE
    await settle(2 * MINUTE)
    await point('pointermove')
    await focusWindow()
  }

  it('keeps its rows in place under the pointer, until that has left', async () => {
    await again(await twoOfYours())
    expect(under('Yours')).toEqual(['Change 1', 'Change 2'])
    await point('pointerout')
    expect(under('Yours')).toEqual(['Change 2', 'Change 1'])
  })

  it('shows a first list as it comes, also with the pointer where it will be', async () => {
    fakePr({ number: 3, author: 'you-at-work' })
    await twoOfYours()
    github.hold = 'prs.list'
    await act(async () => void (await switchGitHub('you-at-work')))
    await settle(1)
    expect(under('Yours')).toEqual([])
    await point('pointermove')
    letGo()
    await settle(1)
    expect(under('Yours')).toEqual(['Change 3'])
    await point('pointerout')
  })

  it('never keeps another account’s rows', async () => {
    fakePr({ number: 3, author: 'you-at-work' })
    await again(await twoOfYours())
    await act(async () => void (await switchGitHub('you-at-work')))
    await settle(1)
    expect(under('Yours')).toEqual(['Change 3'])
  })
})
