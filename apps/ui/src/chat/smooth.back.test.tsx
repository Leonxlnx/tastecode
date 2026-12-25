// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { ChatItem } from '@yolren/contracts'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createRevealClock, replaceRevealClock } from './reveal-clock'
import { fakeRevealEnvironment, visibleText } from './reveal-clock.fixture'
import { SayRow } from './smooth'

// React's act() outside a test renderer.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

type Said = Extract<ChatItem, { kind: 'text' }>

const ANSWER = `I read the store, the save path and the routes. Drafts can be kept with a small layer.

## The plan

Drafts are kept per document, not per tab, so two tabs see **the same draft** and nothing is lost.

- **Write-behind:** each change is queued and written at most every 400 ms.
- **Recovery:** a draft newer than the copy is offered back with \`one click\`.

### What it costs

| Moment | Work | Budget |
| --- | --- | --- |
| A key press | queue one change | under 0.1 ms |
| Every 400 ms | one write | 2 to 4 ms, off the frame |
| Opening a document | one read | under 10 ms |

### The storage layer

The draft store is a thin wrapper over the existing one:

\`\`\`ts
export async function saveDraft(doc: string, text: string) {
  await db.put('drafts', { doc, text, at: Date.now() })
}
\`\`\`

The tests for it [run on their own](https://example.com/tests), as before.
`

let fake = fakeRevealEnvironment()
let root: Root | null = null
let box: HTMLDivElement

beforeEach(() => {
  fake = fakeRevealEnvironment()
  replaceRevealClock(createRevealClock(fake.env))
  box = document.createElement('div')
  document.body.append(box)
  root = createRoot(box)
})

afterEach(() => {
  act(() => root?.unmount())
  root = null
  box.remove()
  replaceRevealClock(undefined)
})

/** The same numbers every time. */
function dice(seed: number) {
  let at = seed
  return (upTo: number) => {
    at = (at * 1103515245 + 12345) % 2147483648
    return at % upTo
  }
}

const draw = (text: string) =>
  act(async () =>
    root!.render(<SayRow item={{ id: 'x1', kind: 'text', text, live: true } as Said} chat="c1" />),
  )
const shown = () => visibleText(box.querySelector<HTMLElement>('.yl-say')!, fake.ranges())

describe('a table that gets another row', () => {
  it('lets the row out like any words, though the table was shown to its end', async () => {
    const upTo = ANSWER.indexOf('| Every 400 ms')
    await draw(ANSWER.slice(0, 20))
    await draw(ANSWER.slice(0, upTo))
    for (let i = 0; i < 90; i++) act(() => fake.frame(16))
    expect(shown()).toContain('under 0.1 ms')
    await draw(ANSWER.slice(0, ANSWER.indexOf('| Opening')))
    expect(box.textContent).toContain('one write')
    expect(shown()).not.toContain('one write')
  })
})

describe('a long answer in pieces of any size', () => {
  it.each([1, 2, 3, 4, 5, 6])('never hides words again that were shown (%i)', async (seed) => {
    const roll = dice(seed)
    let upTo = 0
    let before = ''
    while (upTo < ANSWER.length) {
      upTo += 1 + roll(24)
      const text = ANSWER.slice(0, upTo)
      await draw(text)
      for (let i = roll(5); i >= 0; i--) {
        act(() => fake.frame(16))
        const now = shown()
        expect(now.length, `after ${JSON.stringify(before.slice(-40))}`).toBeGreaterThanOrEqual(
          before.length - 3,
        )
        before = now
      }
    }
  })
})
