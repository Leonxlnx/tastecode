import { describe, expect, it } from 'vitest'
import {
  clock,
  letGoWords,
  minutesIn,
  MOST,
  placeOf,
  shareOf,
  waitName,
  WAITS,
  waitSaid,
} from './wait'

describe('how long a question waits', () => {
  it('has a place on the ruler for every time, between two marks if it must', () => {
    WAITS.forEach((wait, at) => expect(placeOf(wait)).toBe(at))
    expect(placeOf(12)).toBeCloseTo(9.4)
    expect(placeOf(25)).toBeCloseTo(11.5)
    expect(placeOf(500)).toBe(placeOf(MOST))
  })

  it('finds the minutes in what was typed or pasted', () => {
    expect(['', 'x', '0', '07', '25 min', '1.5', '٣'].map(minutesIn)).toEqual([
      '',
      '',
      '',
      '7',
      '25',
      '1',
      '',
    ])
  })

  it('reads as a time, or as none', () => {
    expect([waitName(1), waitName(45), waitName(null)]).toEqual(['1 min', '45 min', 'No limit'])
    expect([waitSaid(1), waitSaid(2)]).toEqual(['1 minute', '2 minutes'])
    expect([shareOf(15), shareOf(60), shareOf(null)]).toEqual([0.25, 1, 1])
  })

  it('counts down as a clock does, and never under nothing', () => {
    expect([clock(300_000), clock(59_001), clock(900), clock(-5)]).toEqual([
      '5:00',
      '1:00',
      '0:01',
      '0:00',
    ])
  })

  it('says in the chat how a question ended that nobody answered', () => {
    expect(letGoWords({ by: 'wait', minutes: 5 })).toBe(
      'No answer in 5 min, so the agent went on by itself',
    )
    expect(letGoWords({ by: 'off' })).toBe(
      'Questions were turned off, so the agent went on by itself',
    )
  })
})
