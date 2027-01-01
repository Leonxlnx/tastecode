import type { ChatSummary } from '@yolren/contracts'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HELPERS_SETTLE_MS, PING_HOLDS_MS, SETTLE_MS, watchNews, type News } from './news'

const chat = (state: string, more: Partial<ChatSummary> = {}) =>
  ({ id: 'a', title: 'Fix the login', state, updated: Date.now(), ...more }) as ChatSummary
const ask = (id: string, kind: 'approval' | 'question' | 'plan' = 'approval', helper?: string) => ({
  id,
  kind,
  text: id,
  since: 1,
  ...(helper ? { helper } : {}),
})

let now: ChatSummary[]
let known: boolean
let watched: string | null
let told: string[]
let over: string[]
let news: ReturnType<typeof watchNews>
beforeEach(() => {
  vi.useFakeTimers()
  now = []
  known = false
  watched = null
  told = []
  over = []
  news = watchNews({
    chat: (id) => now.find((one) => one.id === id),
    watched: (id) => id === watched,
    tell: ({ chat: { id }, kind }: News) => told.push(`${id} ${kind}`),
    over: (id) => over.push(id),
  })
})
afterEach(() => void vi.useRealTimers())

const list = (...chats: ChatSummary[]) => {
  const was = now
  news.heard(was, chats, known)
  now = chats
  known = true
}
const wait = (ms = 1_000) => vi.advanceTimersByTime(ms)

describe('a turn that ends', () => {
  it('is told a moment later, also after two seconds of work', () => {
    list(chat('idle'))
    list(chat('running'))
    wait(2_000)
    list(chat('idle'))
    expect(told).toEqual([])
    wait(SETTLE_MS.done)
    expect(told).toEqual(['a done'])
  })

  it('is no news when the next message starts at once', () => {
    list(chat('running'))
    list(chat('idle'))
    wait(300)
    list(chat('running'))
    wait(60_000)
    expect(told).toEqual([])
    list(chat('idle'))
    wait()
    expect(told).toEqual(['a done'])
  })

  it('is no news when the person stopped it, here or elsewhere, or closed the app over it', () => {
    list(chat('running'))
    news.stopped('a')
    // Another chat changes meanwhile: this one is still at work in that list.
    list(chat('running'), chat('running', { id: 'b' }))
    list(chat('idle'), chat('running', { id: 'b' }))
    wait()
    list(chat('running'))
    list(chat('idle', { ended: { cut: true } }))
    wait()
    list(chat('running'))
    list(chat('idle', { stopped: true }))
    wait()
    expect(told).toEqual([])
    // The next turn is another one.
    list(chat('running'))
    list(chat('idle'))
    wait()
    expect(told).toEqual(['a done'])
  })

  it('says nothing of a part cut by a restart that is about to go on, whatever was lost with it', () => {
    const lost = { count: 1, names: ['Tests'] }
    list(chat('running'))
    list(chat('idle', { stopped: true, goesOnSoon: true, lost }))
    wait(5_000)
    expect(told).toEqual([])
    list(chat('running', { lost }))
    list(chat('idle', { ended: { said: 'Done.' } }))
    wait()
    expect(told).toEqual(['a done'])
  })

  it('is news again once it goes on by itself after the app was closed over it', () => {
    list(chat('idle', { stopped: true, ended: { cut: true } }))
    list(chat('running'))
    list(chat('idle', { ended: { said: 'Done.' } }))
    wait()
    expect(told).toEqual(['a done'])
  })

  it('is not told to somebody who saw it, whatever they turn to next', () => {
    watched = 'a'
    list(chat('running'))
    list(chat('idle'))
    watched = null
    wait()
    expect(told).toEqual([])
    // Nor to somebody who came to it before the word was out.
    list(chat('running'))
    list(chat('idle'))
    watched = 'a'
    wait()
    expect(told).toEqual([])
  })

  it('that leaves a plan waits for a go', () => {
    list(chat('running'))
    list(chat('idle', { waiting: [ask('plan:1', 'plan')] }))
    wait()
    expect(told).toEqual(['a needs'])
    // The plan is still there: told once.
    list(chat('idle', { waiting: [ask('plan:1', 'plan')], unread: true }))
    wait()
    expect(told).toEqual(['a needs'])
  })

  it('on an error is told as that, also from a question', () => {
    list(chat('running'))
    list(chat('failed'))
    wait()
    list(chat('waiting', { waiting: [ask('1')] }))
    wait()
    list(chat('failed'))
    wait()
    expect(told).toEqual(['a failed', 'a needs', 'a failed'])
  })

  it('waits for the turn its helpers begin, and is told without one', () => {
    const helpers = { background: { agents: 1, commands: 0, since: 1, busy: true } }
    list(chat('running'))
    list(chat('idle', helpers))
    wait(60_000)
    list(chat('idle'))
    wait()
    expect(told).toEqual([])
    wait(HELPERS_SETTLE_MS)
    expect(told).toEqual(['a done'])
  })
})

describe('a chat that asks', () => {
  it('is told each time it asks for something new', () => {
    list(chat('running'))
    list(chat('waiting', { waiting: [ask('1')] }))
    wait()
    expect(told).toEqual(['a needs'])
    list(chat('waiting', { waiting: [ask('1')], unread: true }))
    wait()
    expect(told).toEqual(['a needs'])
    list(chat('waiting', { waiting: [ask('1'), ask('2', 'question')] }))
    wait()
    expect(told).toEqual(['a needs', 'a needs'])
  })

  it('is not told when that is answered at once', () => {
    list(chat('running'))
    list(chat('waiting', { waiting: [ask('1')] }))
    wait(100)
    list(chat('running'))
    wait()
    expect(told).toEqual([])
  })

  it('is told for a helper of its agent, while it works or rests', () => {
    list(chat('running'))
    list(chat('running', { waiting: [ask('1', 'approval', 'h')] }))
    wait()
    expect(told).toEqual(['a needs'])
  })

  it('is told by a host that only says it waits', () => {
    list(chat('running'))
    list(chat('waiting'))
    wait()
    // What for is read later: the same ask.
    list(chat('waiting', { waiting: [ask('1')] }))
    wait()
    expect(told).toEqual(['a needs'])
  })

  it('is not told as the app starts, nor when the line comes back', () => {
    const asks = chat('waiting', { waiting: [ask('1')] })
    list(asks)
    wait()
    list({ ...asks, updated: 2 })
    wait()
    expect(told).toEqual([])
  })
})

describe('a chat that was not there before', () => {
  it('is told when it just began to wait or failed: a scheduled one', () => {
    list(chat('idle'))
    list(chat('idle'), chat('waiting', { id: 'b', waiting: [ask('1')] }))
    wait()
    list(...now, chat('failed', { id: 'c' }))
    wait()
    expect(told).toEqual(['b needs', 'c failed'])
  })

  it('is not told when it came back from the archive or was imported', () => {
    list(chat('idle'))
    const old = { updated: Date.now() - 3_600_000 }
    list(
      chat('idle'),
      chat('waiting', { id: 'b', waiting: [ask('1')], ...old }),
      chat('failed', { id: 'c', ...old }),
    )
    wait()
    expect(told).toEqual([])
  })
})

describe('an agent that calls its person', () => {
  it('keeps its note when its turn ends next, and a later end is news again', () => {
    list(chat('running'))
    news.pinged('a')
    list(chat('idle'))
    wait()
    expect(told).toEqual([])
    expect(over).toEqual([])
    list(chat('running'))
    wait(PING_HOLDS_MS)
    expect(over).toEqual([])
    list(chat('idle'))
    wait()
    expect(told).toEqual(['a done'])
  })

  it('does not stand in the way of what needs you or went wrong', () => {
    list(chat('running'))
    news.pinged('a')
    list(chat('waiting', { waiting: [ask('1')] }))
    wait()
    list(chat('running'))
    list(chat('failed'))
    wait()
    expect(told).toEqual(['a needs', 'a failed'])
  })

  it('takes the place of an end that is about to be told', () => {
    list(chat('running'))
    list(chat('idle'))
    news.pinged('a')
    wait()
    expect(told).toEqual([])
  })

  it('leaves the end to be told where the ping reached nobody', () => {
    list(chat('running'))
    news.pinged('a')
    list(chat('idle'))
    wait()
    expect(told).toEqual([])
    news.unpinged('a')
    expect(told).toEqual(['a done'])
    // Also one that ends after that.
    news.seen('a')
    list(chat('running'))
    news.pinged('a')
    news.unpinged('a')
    list(chat('idle'))
    wait()
    expect(told).toEqual(['a done', 'a done'])
    // Seen meanwhile, or at work again: there is nothing to tell.
    list(chat('running'))
    news.pinged('a')
    list(chat('idle'))
    wait()
    news.seen('a')
    news.unpinged('a')
    list(chat('running'))
    news.pinged('a')
    list(chat('idle'))
    wait()
    list(chat('running'))
    news.unpinged('a')
    expect(told).toEqual(['a done', 'a done'])
  })

  it('is over once the chat was seen, here or elsewhere', () => {
    list(chat('running'))
    news.pinged('a')
    news.seen('a')
    expect(over).toEqual(['a'])
    list(chat('idle'))
    wait()
    expect(told).toEqual(['a done'])
    list(chat('running', { unread: true }))
    over.length = 0
    news.pinged('a')
    list(chat('running', { unread: false }))
    expect(over).toEqual(['a'])
  })
})

describe('what was told is over', () => {
  it('once the chat was seen, was read elsewhere, goes on, is answered, or is gone', () => {
    const done = () => {
      list(chat('running'))
      list(chat('idle', { unread: true }))
      wait()
    }
    done()
    news.seen('a')
    expect(over).toEqual(['a'])
    // Told already, or never: nothing to take back.
    news.seen('a')
    expect(over).toEqual(['a'])
    done()
    list(chat('idle', { unread: false }))
    expect(over).toHaveLength(2)
    done()
    list(chat('running'))
    expect(over).toHaveLength(3)
    list(chat('waiting', { waiting: [ask('1')] }))
    wait()
    list(chat('running'))
    expect(over).toHaveLength(4)
    done()
    list()
    expect(over).toHaveLength(5)
  })

  it('also when it was told before the app was started again', () => {
    list(chat('idle'))
    news.seen('a', true)
    expect(over).toEqual(['a'])
  })
})

it('says nothing of the agent in the editor', () => {
  list(chat('running', { kind: 'inline' }))
  list(chat('idle', { kind: 'inline' }))
  wait()
  expect(told).toEqual([])
})
