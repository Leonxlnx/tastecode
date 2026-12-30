// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest'
import { fitResets } from './fitResets'

afterEach(() => document.body.replaceChildren())

/** A list as Settings › Usage draws it. happy-dom lays nothing out, so each line's room is given:
    `text` is what its words need, `room` what it has, in the long form and in the short one. */
type Line = { text: [long: number, short: number]; room: [long: number, short: number] }
function list(names: Line[], times: Line[]) {
  const box = document.createElement('div')
  box.innerHTML = [
    ...names.map(() => '<div class="f-usage-plan"><i class="yl-set__about">Name</i></div>'),
    ...times.map(() => '<div class="f-ring__words"><span>Weekly</span><span>Time</span></div>'),
  ].join('')
  document.body.append(box)
  const lines = [...box.querySelectorAll('.yl-set__about, .f-ring__words > span + span')]
  ;[...names, ...times].forEach((line, at) => {
    const now = (of: [number, number]) => of[box.dataset.short === undefined ? 0 : 1]
    const el = lines[at]!
    Object.defineProperties(el, {
      clientWidth: { get: () => now(line.room) },
      scrollWidth: { get: () => Math.max(now(line.text), now(line.room)) },
      getBoundingClientRect: { value: () => new DOMRect(0, 0, now(line.room), 16) },
    })
  })
  return box
}
const isShort = (box: HTMLElement) => {
  fitResets(box)
  return box.dataset.short !== undefined
}

const fits: Line = { text: [98, 60], room: [98, 60] }

describe('"Resets" under the rings of a list', () => {
  it('is said where every ring and every name has room for it', () => {
    expect(isShort(list([{ text: [180, 180], room: [200, 260] }], [fits, fits]))).toBe(false)
  })

  it('is left out under all of them where one has no room', () => {
    expect(isShort(list([], [fits, { text: [98, 60], room: [90, 90] }]))).toBe(true)
  })

  it('is left out where a name would be cut for it', () => {
    expect(isShort(list([{ text: [180, 180], room: [128, 190] }], [fits]))).toBe(true)
  })

  it('stays where a name is cut with and without it, in a line of its own', () => {
    expect(isShort(list([{ text: [500, 500], room: [349, 349] }], [fits]))).toBe(false)
  })

  it('comes back when there is room again', () => {
    const line: Line = { text: [98, 60], room: [90, 90] }
    const box = list([], [line])
    expect(isShort(box)).toBe(true)
    line.room = [120, 120]
    expect(isShort(box)).toBe(false)
  })
})

describe('a very long plan beside its limits', () => {
  /** A limit's name that needs `text`, with the room it has as things are and with the plan held short. */
  const limitIn = (text: number, room: number, held: number) => {
    const box = document.createElement('div')
    box.innerHTML = '<div class="f-ring__words"><span>Opus weekly</span></div>'
    document.body.append(box)
    const now = () => (box.dataset.tight === undefined ? room : held)
    Object.defineProperties(box.querySelector('span')!, {
      clientWidth: { get: now },
      scrollWidth: { get: () => Math.max(text, now()) },
      getBoundingClientRect: { value: () => new DOMRect(0, 0, now(), 17) },
    })
    fitResets(box)
    return box.dataset.tight !== undefined
  }

  it('is held short where a limit could not be read for it', () => {
    expect(limitIn(80, 60, 90)).toBe(true)
  })

  it('is said whole where every limit has its room, or none is helped', () => {
    expect(limitIn(80, 90, 120)).toBe(false)
    expect(limitIn(300, 120, 120)).toBe(false)
  })
})
