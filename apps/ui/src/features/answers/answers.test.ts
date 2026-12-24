import type { ChatQuestion } from '@yolren/contracts'
import { describe, expect, it } from 'vitest'
import {
  afterPick,
  answeredAll,
  answersOf,
  ownChosen,
  trayWords,
  valuesOf,
  withOwn,
  type Own,
} from './answers'

const one = (more: Partial<ChatQuestion> = {}): ChatQuestion => ({
  question: 'Which way?',
  multi: false,
  options: [{ label: 'A' }, { label: 'B' }],
  ...more,
})

describe('a question’s answers as they’re given', () => {
  it('sends the option picked, as before, when the question takes no words', () => {
    const question = one()
    expect(answersOf([question], { 'Which way?': ['B'] }, {})).toEqual({ 'Which way?': 'B' })
    expect(ownChosen(question, { 'Which way?': { on: true, text: 'mine' } })).toBe(false)
  })

  it('sends your own words for a single choice, and an option picked after them wins', () => {
    const question = one({ other: true })
    const chosen = withOwn(question, { on: true, text: '' }, { 'Which way?': ['A'] }, {})
    // Choosing "Something else" puts the option down.
    expect(chosen.picked).toEqual({ 'Which way?': [] })
    const typed = withOwn(question, { on: true, text: '  my own, way ' }, chosen.picked, chosen.own)
    expect(answersOf([question], typed.picked, typed.own)).toEqual({ 'Which way?': 'my own, way' })
    // An option picked: the words are put down, and kept.
    const own = afterPick('Which way?', false, typed.own)
    expect(own['Which way?']).toEqual({ on: false, text: '  my own, way ' })
    expect(valuesOf(question, { 'Which way?': ['B'] }, own)).toEqual(['B'])
    // Even before the card has put them down (the quick pick sends at once).
    expect(valuesOf(question, { 'Which way?': ['B'] }, typed.own)).toEqual(['B'])
  })

  it('sends picks and words together for a multiple choice, words last', () => {
    const question = one({ multi: true, other: true })
    const own: Own = { 'Which way?': { on: true, text: 'C' } }
    expect(afterPick('Which way?', true, own)).toBe(own)
    expect(withOwn(question, { on: true, text: 'C' }, { 'Which way?': ['A'] }, {}).picked).toEqual({
      'Which way?': ['A'],
    })
    expect(answersOf([question], { 'Which way?': ['B', 'A'] }, own)).toEqual({
      'Which way?': 'B, A, C',
    })
    expect(
      valuesOf(question, { 'Which way?': ['A'] }, { 'Which way?': { on: false, text: 'C' } }),
    ).toEqual(['A'])
  })

  it('takes words alone where there is nothing to pick', () => {
    const question = one({ options: [], other: true })
    expect(ownChosen(question, {})).toBe(true)
    expect(answeredAll([question], {}, {})).toBe(false)
    expect(answeredAll([question], {}, { 'Which way?': { on: false, text: '   ' } })).toBe(false)
    const own: Own = { 'Which way?': { on: true, text: 'north' } }
    expect(answeredAll([question], {}, own)).toBe(true)
    expect(answersOf([question], {}, own)).toEqual({ 'Which way?': 'north' })
  })

  it('is complete only when every question has an answer', () => {
    const first = one({ other: true })
    const second = one({ question: 'How far?', options: [], other: true })
    const picked = { 'Which way?': ['A'] }
    expect(answeredAll([first, second], picked, {})).toBe(false)
    const own: Own = { 'How far?': { on: true, text: 'far' } }
    expect(answeredAll([first, second], picked, own)).toBe(true)
    expect(answersOf([first, second], picked, own)).toEqual({
      'Which way?': 'A',
      'How far?': 'far',
    })
  })

  it('says on the tray what to do', () => {
    expect(trayWords([one()], true, {})).toBe('Pick one to answer')
    expect(trayWords([one({ other: true })], true, {})).toBe('Pick one to answer')
    expect(trayWords([one({ options: [], other: true })], true, {})).toBe('Write, then answer')
    expect(trayWords([one(), one({ question: 'Two?' })], false, {})).toBe('Pick, then answer')
  })

  it('asks for no pick any more once "Something else" is chosen', () => {
    const question = one({ other: true })
    const chosen = { 'Which way?': { on: true, text: '' } }
    expect(trayWords([question], true, chosen)).toBe('Write, then answer')
    expect(trayWords([question], true, { 'Which way?': { on: true, text: 'north' } })).toBe(
      'Write, then answer',
    )
    // Put down again: an option was picked after all.
    expect(trayWords([question], true, afterPick('Which way?', false, chosen))).toBe(
      'Pick one to answer',
    )
  })
})
