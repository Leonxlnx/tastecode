import type { ChatTask } from '@yolren/contracts'
import { describe, expect, it } from 'vitest'
import type { DomainEvent } from '../core/dev'
import { ChatMirror } from './mirror'
import { ToDo } from './to-do'

/** `read✓ write… test`: finished, under way, still to do. */
const list = (words: string): ChatTask[] =>
  words
    .split(' ')
    .filter(Boolean)
    .map((word) => ({
      text: word.replace(/[✓…]$/, ''),
      state: word.endsWith('✓') ? 'done' : word.endsWith('…') ? 'running' : 'pending',
    }))
const words = (tasks: readonly ChatTask[]) =>
  tasks
    .map(({ text, state }) => text + (state === 'done' ? '✓' : state === 'running' ? '…' : ''))
    .join(' ')

const toDo = (before: string) => {
  const one = new ToDo()
  one.told(list(before))
  one.asked()
  return (now: string) => words(one.told(list(now)))
}

describe('what of the list is about the newest message', () => {
  it('is all but what was finished as it was sent', () => {
    const told = toDo('tests✓ logo✓ glass…')
    expect(told('tests✓ logo✓ glass✓ line… check')).toBe('glass✓ line… check')
    expect(told('tests✓ logo✓ glass✓ line✓ check✓')).toBe('glass✓ line✓ check✓')
  })

  it('has a task that is opened again, also once it is finished again', () => {
    const told = toDo('tests✓ logo✓')
    expect(told('tests… logo✓')).toBe('tests…')
    expect(told('tests✓ logo✓')).toBe('tests✓')
  })

  it('tells two tasks of the same words apart by their order', () => {
    const told = toDo('tests✓ logo✓ tests')
    expect(told('tests✓ logo✓ tests…')).toBe('tests…')
    expect(told('tests✓ logo✓ tests✓ tests')).toBe('tests✓ tests')
    expect(toDo('tests✓')('tests… tests✓')).toBe('tests… tests✓')
  })

  it('is all of a list made anew, whatever its tasks are called', () => {
    expect(toDo('read✓ fix✓ tests✓')('look✓ build… tests✓')).toBe('look✓ build… tests✓')
    // One that only lost a few of its finished tasks goes on.
    expect(toDo('read✓ fix✓ tests✓')('fix✓ tests✓ build…')).toBe('build…')
  })
})

describe('the list a chat shows', () => {
  const turn = (id: string): DomainEvent => ({
    type: 'turn.started',
    turn: { id, threadId: 'th', status: 'running', createdAt: 1 },
  })
  const ended = (turnId: string): DomainEvent => ({
    type: 'turn.completed',
    turnId,
    status: 'completed',
    completedAt: 2,
  })
  const you = (id: string, turnId: string): DomainEvent => ({
    type: 'item.completed',
    item: {
      id,
      turnId,
      type: 'message',
      role: 'user',
      text: id,
      status: 'completed',
      createdAt: 1,
    },
  })
  const plan = (turnId: string, tasks: string): DomainEvent => ({
    type: 'plan.updated',
    turnId,
    steps: list(tasks).map(({ text, state }) => ({ text, status: state })),
  })
  const mirror = () => new ChatMirror({ cwd: '/home/me/app', setup: {} as never, now: () => 10 })
  const first = [turn('t1'), you('u1', 't1'), plan('t1', 'tests✓ logo✓ glass…'), ended('t1')]

  it('begins anew with your message, live and read from the log', () => {
    const log = [...first, turn('t2'), you('u2', 't2'), plan('t2', 'tests✓ logo✓ glass✓ line…')]
    const live = mirror()
    for (const [at, event] of log.entries()) live.apply(event, at + 1)
    const read = mirror()
    read.replay(log.map((event, at) => ({ seq: at + 1, event })))
    for (const chat of [live, read]) expect(words(chat.info.tasks)).toBe('glass✓ line…')
  })

  it('goes on with a turn the agent begins by itself', () => {
    const chat = mirror()
    const log = [
      ...first,
      turn('t2'),
      you('u2', 't2'),
      plan('t2', 'tests✓ logo✓ glass✓ line…'),
      ended('t2'),
      turn('t3'),
      plan('t3', 'tests✓ logo✓ glass✓ line✓ check…'),
    ]
    for (const [at, event] of log.entries()) chat.apply(event, at + 1)
    expect(words(chat.info.tasks)).toBe('glass✓ line✓ check…')
  })

  const said = (id: string, turnId: string): DomainEvent => ({
    type: 'item.completed',
    item: {
      id,
      turnId,
      type: 'message',
      role: 'assistant',
      text: id,
      status: 'completed',
      createdAt: 1,
    },
  })

  it('stays as the agent goes on by itself, from the first thing it does, live and read back', () => {
    const log = [
      turn('t1'),
      you('u1', 't1'),
      plan('t1', 'read✓ build… check'),
      ended('t1'),
      turn('t2'),
      said('The build is done.', 't2'),
    ]
    const live = mirror()
    for (const [at, event] of log.slice(0, -1).entries()) live.apply(event, at + 1)
    // Who began the turn is not known yet: the window is told nothing of them.
    const tasksTold = () =>
      live.drain().events.flatMap((event) => ('info' in event ? (event.info.tasks ?? []) : []))
    live.drain()
    live.apply(log.at(-1)!, log.length)
    expect(words(tasksTold())).toBe('read✓ build… check')
    const read = mirror()
    read.replay(log.map((event, at) => ({ seq: at + 1, event })))
    for (const chat of [live, read]) {
      expect(words(chat.info.tasks)).toBe('read✓ build… check')
      // And through one turn after the other, until you say something.
      for (const event of [ended('t2'), turn('t3'), said('So is the check.', 't3'), ended('t3')])
        chat.apply(event)
      expect(words(chat.info.tasks)).toBe('read✓ build… check')
      for (const event of [turn('t4'), you('u4', 't4'), said('Yes.', 't4')]) chat.apply(event)
      expect(chat.info.tasks).toEqual([])
    }
  })

  it('does not come back where the agent was on none of them, or has told another', () => {
    const chat = mirror()
    const go = (...log: DomainEvent[]) => log.forEach((event) => chat.apply(event))
    go(turn('t1'), you('u1', 't1'), plan('t1', 'read✓ build'), ended('t1'))
    go(turn('t2'), said('Hello.', 't2'))
    expect(chat.info.tasks).toEqual([])
    go(plan('t2', 'read✓ build…'), ended('t2'), turn('t3'), plan('t3', 'read✓ build✓ ship…'))
    go(said('On it.', 't3'))
    expect(words(chat.info.tasks)).toBe('read✓ build✓ ship…')
  })

  it('has nothing of the turn before for a message told ahead of its own turn', () => {
    const chat = mirror()
    for (const event of [turn('t1'), you('u1', 't1'), plan('t1', 'a✓ b…'), ended('t1')])
      chat.apply(event)
    chat.apply(you('u2', 't2'))
    expect(chat.info.tasks).toEqual([])
    for (const event of [turn('t2'), said('Yes.', 't2')]) chat.apply(event)
    expect(chat.info.tasks).toEqual([])
  })

  it('drops what is finished as you write into a turn under way, and is told once of it', () => {
    const chat = mirror()
    for (const [at, event] of [turn('t1'), you('u1', 't1'), plan('t1', 'a✓ b✓ c…')].entries())
      chat.apply(event, at + 1)
    expect(words(chat.info.tasks)).toBe('a✓ b✓ c…')
    chat.drain()
    chat.apply(you('u2', 't1'), 4)
    expect(words(chat.info.tasks)).toBe('c…')
    expect(chat.drain().events).toContainEqual({ info: { tasks: list('c…') } })
    chat.apply(plan('t1', 'a✓ b✓ c✓ d…'), 5)
    // The same message told again later is not a new one.
    chat.apply(you('u2', 't1'), 6)
    expect(words(chat.info.tasks)).toBe('c✓ d…')
  })

  it('is right where the message is further back than the part of the log that is read', () => {
    const chat = mirror()
    const log = [
      plan('t1', 'tests✓ logo✓ glass…'),
      turn('t9'),
      plan('t9', 'tests✓ logo✓ glass✓ x…'),
    ]
    chat.replay(log.map((event, at) => ({ seq: at + 40, event })))
    expect(words(chat.info.tasks)).toBe('glass✓ x…')
    // Nothing of a list that is only the old one is shown.
    const old = mirror()
    old.replay([{ seq: 1, event: log[0]! }])
    expect(old.info.tasks).toEqual([])
  })
})
