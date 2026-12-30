// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { settled } from './window'

// Reading a CSS animation's timing brings the page's style and layout up to date. Turns drawn
// back (a chat tab coming back from resting, turns scrolled back into view) have their
// entrance animations finished before paint; finishing one and then reading the next laid the
// page out once per animation (55 layouts for five turns in the app). All timings are read
// first, then all are finished.
;(globalThis as Record<string, unknown>)['CSSAnimation'] ??= class CSSAnimation {}

function wrapWith(log: string[], name: string, iterations: number[]) {
  const Kind = (globalThis as unknown as { CSSAnimation: { prototype: object } }).CSSAnimation
  const animations = iterations.map((count, at) =>
    Object.assign(Object.create(Kind.prototype) as object, {
      effect: {
        getTiming: () => {
          log.push(`timing ${name}${at}`)
          return { iterations: count }
        },
      },
      finish: () => log.push(`finish ${name}${at}`),
    }),
  )
  return { getAnimations: () => animations } as unknown as Element
}

describe('settled', () => {
  it('reads every timing before it finishes any animation', () => {
    const log: string[] = []
    settled([wrapWith(log, 'a', [1, 1]), wrapWith(log, 'b', [1, Infinity, 1])])
    const firstFinish = log.findIndex((line) => line.startsWith('finish'))
    expect(log.slice(0, firstFinish).every((line) => line.startsWith('timing'))).toBe(true)
    expect(log.slice(firstFinish).every((line) => line.startsWith('finish'))).toBe(true)
    expect(log.filter((line) => line.startsWith('finish'))).toEqual([
      'finish a0',
      'finish a1',
      'finish b0',
      'finish b2',
    ])
  })

  it('asks once for many turns, and ends only what is in them', () => {
    const log: string[] = []
    const Kind = (globalThis as unknown as { CSSAnimation: { prototype: object } }).CSSAnimation
    const column = { asked: 0, parentElement: null }
    const turns = ['a', 'b', 'c'].map(() => ({ parentElement: column }))
    const animations = turns.map((turn, at) =>
      Object.assign(Object.create(Kind.prototype) as object, {
        effect: { target: { parentElement: turn }, getTiming: () => ({ iterations: 1 }) },
        finish: () => log.push(`finish ${at}`),
      }),
    )
    Object.assign(column, {
      getAnimations: () => {
        column.asked++
        return animations
      },
    })
    settled(turns.slice(0, 2) as unknown as Element[])
    expect(column.asked).toBe(1)
    expect(log).toEqual(['finish 0', 'finish 1'])
  })

  it('leaves animations that run forever (a spinner) and other animations alone', () => {
    const log: string[] = []
    const other = { finish: () => log.push('finish other') }
    settled([
      wrapWith(log, 'a', [Infinity]),
      { getAnimations: () => [other] } as unknown as Element,
    ])
    expect(log).toEqual(['timing a0'])
  })
})
