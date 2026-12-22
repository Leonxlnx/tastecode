// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ChatHunk } from '@yolren/contracts'
import { Patch } from './items'
import { counted, paint } from './highlight'

const hunk = (...lines: string[]): ChatHunk => ({ oldStart: 4, newStart: 4, lines })

let root: Root
let place: HTMLDivElement
const draw = (hunks: ChatHunk[], file: string) =>
  act(async () => root.render(<Patch hunks={hunks} file={file} />))
const text = () => [...place.querySelectorAll('.yl-diff__text')].map((line) => line.textContent)
const inked = (kind: string) =>
  [...place.querySelectorAll(`.${kind}`)].map((one) => one.textContent)

/** Waits for the colours: the first ones load the grammars. */
const inkedSoon = (kind: string, words: string[]) =>
  vi.waitFor(
    async () => {
      await act(async () => new Promise((resolve) => setTimeout(resolve, 5)))
      expect(inked(kind)).toEqual(words)
    },
    { timeout: 50_000, interval: 20 },
  )

beforeAll(async () => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  // Every diff counts as in view (the observer is the browser's).
  vi.stubGlobal('IntersectionObserver', undefined)
  await paint('ts', 'let warm = 1', false)
})

beforeEach(() => {
  place = document.createElement('div')
  document.body.append(place)
  root = createRoot(place)
})
afterEach(async () => {
  await act(async () => root.unmount())
  place.remove()
})

describe('a diff in the chat', () => {
  it('is drawn in the colours of its file, both sides, every character kept', async () => {
    await draw(
      [hunk(' import x', '-const a = "old" // why', '+const a = "new" // why', ' return a')],
      'src/a.ts',
    )
    expect(text()).toEqual([
      'import x',
      'const a = "old" // why',
      'const a = "new" // why',
      'return a',
    ])
    await inkedSoon('f-code-k', ['import', 'const', 'const', 'return'])
    expect(inked('f-code-c')).toEqual(['// why', '// why'])
    expect(text()).toEqual([
      'import x',
      'const a = "old" // why',
      'const a = "new" // why',
      'return a',
    ])
  })

  it('marks the words that changed inside a line, before any colour is read', async () => {
    await draw([hunk('-the port is 4000 here', '+the port is 5000 here')], 'notes')
    expect(inked('yl-diff__word')).toEqual(['4000', '5000'])
  })

  it('stays plain for a file whose language is not known', async () => {
    await draw([hunk('+const a = 1')], 'notes.unknown')
    await act(async () => new Promise((resolve) => setTimeout(resolve, 60)))
    expect(place.querySelector('.yl-diff__text span')).toBeNull()
  })

  it('has its colours at once when it is opened again', async () => {
    const hunks = [hunk('+const again = 1')]
    await draw(hunks, 'src/again.ts')
    await inkedSoon('f-code-k', ['const'])
    await act(async () => root.render(null))
    const before = counted.paints
    await draw(hunks, 'src/again.ts')
    expect(inked('f-code-k')).toEqual(['const'])
    expect(counted.paints).toBe(before)
  })

  it('is not read again for every piece while it is still being written', async () => {
    const lines = ['+const first = 1']
    await draw([hunk(...lines)], 'src/grow.ts')
    await inkedSoon('f-code-k', ['const'])
    const before = counted.paints
    for (let i = 0; i < 20; i++) {
      lines.push(`+const more${i} = ${i}`)
      await draw([hunk(...lines)], 'src/grow.ts')
      // The lines it had keep their colours meanwhile.
      expect(inked('f-code-k').length).toBeGreaterThan(0)
    }
    expect(counted.paints - before).toBeLessThanOrEqual(1)
    await inkedSoon(
      'f-code-k',
      lines.map(() => 'const'),
    )
  })
})
