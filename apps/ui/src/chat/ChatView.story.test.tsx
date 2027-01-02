// @vitest-environment happy-dom
// What an agent did for one message, in its three levels: a line for the turn, a line for each
// stretch of steps between its texts, a line for each step.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { ChatInfo, ChatItem } from '@yolren/contracts'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const heard = vi.hoisted(() => new Set<(message: unknown) => void>())
vi.mock('../host', async (original) => ({
  ...(await original<typeof import('../host')>()),
  host: {
    available: true,
    engine: false,
    demo: false,
    send: () => {},
    on: (listener: (message: unknown) => void) => {
      heard.add(listener)
      return () => heard.delete(listener)
    },
  },
}))
vi.mock('../Composer', () => ({ Composer: () => null }))
vi.mock('../Tip', () => ({ Tip: () => null }))
vi.mock('../running', () => ({ drawRunning: () => () => {} }))
vi.mock('./ErrorActions', () => ({ ContinueRow: () => null }))

const { ChatView } = await import('./ChatView')

const tell = (message: unknown) => act(() => heard.forEach((listener) => listener(message)))
const state = (now: string) =>
  tell({
    type: 'chat.list',
    chats: [
      {
        id: 'c1',
        title: 'A chat',
        cwd: '',
        agent: 'codex',
        created: 0,
        updated: 0,
        state: now,
        unread: false,
      },
    ],
  })
const history = (items: ChatItem[], info: Partial<ChatInfo> = {}) =>
  tell({ type: 'chat.history', chat: 'c1', items, info: { setup: {}, tasks: [], ...info } })
const event = (...events: unknown[]) => tell({ type: 'chat.events', chat: 'c1', events })

type Tool = Extract<ChatItem, { kind: 'tool' }>
const asked = (id: string, text: string): ChatItem => ({
  id,
  kind: 'user',
  at: 0,
  parts: [{ text }],
})
const said = (id: string, text: string): ChatItem => ({ id, kind: 'text', text })
const ran = (id: string, detail: string, over: Partial<Tool> = {}): ChatItem => ({
  id,
  kind: 'tool',
  tool: 'run',
  name: 'shell',
  title: 'Run',
  detail,
  state: 'done',
  ...over,
})
const ended = (over: object = {}): ChatItem =>
  ({ id: 'turn:t1', kind: 'turn', state: 'done', ms: 363_000, files: [], ...over }) as ChatItem

const PIPELINE =
  "$env:CI='1'; pnpm vitest run src/login --reporter=dot 2>&1 | Select-Object -Last 30"
const WORK = [
  asked('u1', 'Fix the login'),
  said('x1', 'I look at the form first.'),
  ran('s1', "rg -n 'signIn' src | head -40"),
  ran('s2', "sed -n '1,80p' src/login/form.ts"),
  ran('s3', PIPELINE, { about: 'Run the login tests', state: 'failed', output: '1 failed' }),
  said('x2', 'It reads the values too late.'),
  ran('s4', 'pnpm typecheck'),
]

let root: Root | null = null
let page: HTMLDivElement
beforeEach(async () => {
  Element.prototype.animate ??= (() => ({
    cancel() {},
    finish() {},
    onfinish: null,
  })) as unknown as Element['animate']
  page = document.createElement('div')
  document.body.append(page)
  root = createRoot(page)
})
afterEach(async () => {
  await act(() => root?.unmount())
  root = null
  page.remove()
})

const draw = () =>
  act(() =>
    root!.render(
      <ChatView
        id="c1"
        onInfo={() => {}}
        onChanges={() => {}}
        onNew={() => {}}
        onFork={() => {}}
      />,
    ),
  )
const inSight = (el: Element) => !el.closest('.yl-acc:not([data-open])')
/** The lines and texts of the column that can be seen, in order. */
const lines = () =>
  [...page.querySelectorAll('.yl-thread__col :is(.yl-now__did, .yl-tl__row, .yl-say)')]
    .filter(inSight)
    .map((el) => el.textContent)
const line = (words: string) => {
  const all = page.querySelectorAll<HTMLButtonElement>(
    '.yl-thread__col :is(.yl-now__did, .yl-tl__row)',
  )
  const found = [...all].find((el) => inSight(el) && el.textContent!.startsWith(words))
  if (!found) throw new Error(`no line "${words}" in ${JSON.stringify(lines())}`)
  return found
}
const press = (words: string) => act(() => line(words).click())

describe('a finished turn', () => {
  beforeEach(async () => {
    await state('idle')
    await history([...WORK, said('x3', 'It works again.'), ended()])
    await draw()
  })

  it('is one line and its last words', () => {
    expect(lines()).toEqual(['Worked for 6m 3s · 4 steps', 'It works again.'])
  })

  it('opens to its story, a stretch to its steps, and a step to the exact command', async () => {
    await press('Worked for')
    const story = [
      'Worked for 6m 3s · 4 steps',
      'I look at the form first.',
      'Read 1 file, searched once, ran 1 command, 1 failed',
      'It reads the values too late.',
      // A step alone in its stretch is its own line.
      'Runpnpm typecheck',
      'It works again.',
    ]
    expect(lines()).toEqual(story)
    await press('Read 1 file')
    expect(lines()).toEqual([
      ...story.slice(0, 3),
      'SearchsignIn in src',
      'Readform.ts',
      // In the agent's own words, and never the pipeline.
      'Run the login testsFailed',
      ...story.slice(3),
    ])
    await press('Run the login tests')
    const step = line('Run the login tests').closest('.yl-tl')!
    expect(step.querySelector('.yl-tl__full')?.textContent).toBe(PIPELINE)
    expect(step.querySelector('.yl-tl__out')?.textContent).toBe('1 failed')
    // Shut and opened again, what was open in it still is.
    await press('Worked for')
    expect(lines()).toHaveLength(2)
    await press('Worked for')
    expect(inSight(step.querySelector('.yl-tl__full')!)).toBe(true)
  })

  it('has every line as a button that says whether it is open', async () => {
    await press('Worked for')
    await press('Read 1 file')
    const all = [...page.querySelectorAll('.yl-thread__col .yl-tl__row')].filter(inSight)
    expect(all.every((el) => el.tagName === 'BUTTON')).toBe(true)
    expect(line('Read 1 file').getAttribute('aria-expanded')).toBe('true')
    expect(line('Run the login tests').getAttribute('aria-expanded')).toBe('false')
    // No line has a sign of its own.
    expect(page.querySelectorAll('.yl-thread__col .yl-tl__icon')).toHaveLength(0)
  })
})

it('names the files it changed and the subagents it had before how many steps it took', async () => {
  await state('idle')
  const helper = ran('a1', 'Check the links', { tool: 'agent', name: 'Agent', title: 'Subagent' })
  const files = ['a.ts', 'b.ts'].map((path) => ({ path, added: 1, removed: 0 }))
  await history([...WORK, helper, said('x3', 'Done.'), ended({ files })])
  await draw()
  expect(lines()[0]).toBe('Worked for 6m 3s · 2 files changed · 1 subagent')
})

it('says that it asked you something, for your answer has folded away', async () => {
  await state('idle')
  const question = (id: string, ...questions: string[]): ChatItem => ({
    id,
    kind: 'question',
    state: 'answered',
    questions: questions.map((text) => ({ question: text, multi: false, options: [] })),
    answers: Object.fromEntries(questions.map((text) => [text, 'On the server'])),
  })
  const turn = (...items: ChatItem[]) =>
    history([asked('u1', 'Keep my drafts'), ...items, said('x3', 'Done.'), ended()])
  await turn(ran('s1', 'pnpm build'), question('q1', 'Where should they be kept?'))
  await draw()
  expect(lines()[0]).toBe('Worked for 6m 3s · asked you a question')
  await turn(ran('s1', 'pnpm build'), question('q1', 'Where?', 'For how long?'))
  expect(lines()[0]).toBe('Worked for 6m 3s · asked you 2 questions')
})

it('keeps the last words of a turn that stopped before its answer, and a picture it showed', async () => {
  await state('idle')
  await history([
    asked('u1', 'Fix the login'),
    said('x1', 'Here it is: ![the form](shot.png)'),
    ran('s1', 'pnpm build'),
    said('x2', 'Now the tests.'),
    ran('s2', 'pnpm test'),
    ended({ state: 'stopped' }),
  ])
  await draw()
  const seen = lines()
  expect(seen[0]).toBe('Stopped early after 6m 3s · 2 steps')
  expect(seen).toHaveLength(3)
  expect(seen[1]).toContain('Here it is')
  expect(seen[2]).toBe('Now the tests.')
})

describe('a turn under way', () => {
  it('has its newest text and stretch in sight, and keeps open what was opened', async () => {
    await state('running')
    await history(WORK)
    await draw()
    const open = '· 3 steps'
    expect(lines()).toEqual([open, 'It reads the values too late.', 'Runpnpm typecheck'])
    await press(open)
    await press('Read 1 file')
    const opened = lines()
    expect(opened).toHaveLength(8)
    await event({ item: ran('s5', 'pnpm lint') })
    // The two of the stretch are one line; nothing else moved.
    expect(lines()).toEqual([...opened.slice(0, -1), 'Ran 2 commands'])
    await press('Ran 2 commands')
    await event({ item: ran('s6', 'pnpm build') })
    expect(lines().slice(-4)).toEqual([
      'Ran 3 commands',
      'Runpnpm typecheck',
      'Runpnpm lint',
      'Runpnpm build',
    ])
  })

  it('leaves a step you opened where it is as it ends, until you close it or the line', async () => {
    await state('running')
    await history([asked('u1', 'Fix the login'), ran('s1', 'pnpm build', { output: 'built' })])
    await draw()
    await press('Runpnpm build')
    await event({ item: ran('s2', 'pnpm lint') })
    expect(lines()).toEqual(['Ran 2 commands', 'Runpnpm build'])
    expect(inSight(page.querySelector('.yl-tl__out')!)).toBe(true)
    // Closed, it is one of the two.
    await press('Runpnpm build')
    expect(lines()).toEqual(['Ran 2 commands'])
    // Closed with the line over it, it goes as well.
    await press('Ran 2 commands')
    await press('Runpnpm build')
    await press('Ran 2 commands')
    expect(lines()).toEqual(['Ran 2 commands'])
  })

  it('folds nothing away that you have in hand, until it has left the view', async () => {
    vi.useFakeTimers()
    // Everything stands in the view, from its top on.
    let bottom = 100
    const rect = () => ({ top: 0, bottom, height: bottom, left: 0, right: 0, width: 0 }) as DOMRect
    const spies = [
      vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(rect),
      vi.spyOn(Range.prototype, 'getBoundingClientRect').mockImplementation(rect),
    ]
    const pass = async () => {
      // It looks, and then what leaves folds up.
      for (let turn = 0; turn < 3; turn++) await act(async () => void vi.advanceTimersByTime(1000))
    }
    try {
      await state('running')
      await history(WORK)
      await draw()
      const before = lines()
      const node = [...page.querySelectorAll('.yl-say')].filter(inSight).at(-1)!
      document.getSelection()!.selectAllChildren(node)
      await event({ item: said('x3', 'Now the tests.') })
      await pass()
      expect(lines()).toEqual([...before, 'Now the tests.'])
      expect(document.getSelection()!.toString()).toBe('It reads the values too late.')
      document.getSelection()!.removeAllRanges()
      await pass()
      expect(lines()).toEqual(['· 4 steps', 'Now the tests.'])

      await event({ item: ran('s5', 'pnpm test', { output: '3 passed' }) })
      await press('Runpnpm test')
      await event({ item: said('x4', 'All of them pass.') })
      await pass()
      expect(lines()).toEqual(['· 4 steps', 'Now the tests.', 'Runpnpm test', 'All of them pass.'])
      bottom = 0
      await pass()
      expect(lines()).toEqual(['· 5 steps', 'All of them pass.'])
    } finally {
      spies.forEach((spy) => spy.mockRestore())
      document.getSelection()!.removeAllRanges()
      vi.useRealTimers()
    }
  })

  it('gives a step a row of its own only once it takes a while', async () => {
    vi.useFakeTimers({ now: 1_000_000 })
    try {
      await state('running')
      await history(WORK, { since: 1_000_000 })
      await draw()
      const before = lines()
      const test = (over: Partial<Tool>) => event({ item: ran('s5', 'pnpm test', over) })
      await test({ state: 'running', at: Date.now() })
      expect(lines()).toEqual(before)
      await act(async () => void vi.advanceTimersByTime(2100))
      expect(lines()).toEqual([...before, 'Runpnpm test2s'])
      await test({ ms: 2500 })
      expect(lines()).toEqual([...before.slice(0, -1), 'Ran 2 commands'])
    } finally {
      vi.useRealTimers()
    }
  })
})
