// @vitest-environment happy-dom
/** Notes (`> [!WARNING]`) and tables in an answer: what they are drawn as, and what a table's
    Copy gives. */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const clipboard = vi.hoisted(() => ({ text: '', refuse: false }))
vi.mock('../clipboard', () => ({
  copyText: async (text: string) => {
    if (clipboard.refuse) throw new Error('not focused')
    clipboard.text = text
  },
}))

const { Markdown } = await import('./Markdown')

let host: HTMLDivElement
let root: Root

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  clipboard.text = ''
  clipboard.refuse = false
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
})

const draw = (text: string, live = false) =>
  act(async () => root.render(<Markdown text={text} live={live} />))
const all = (selector: string) => [...host.querySelectorAll<HTMLElement>(selector)]

describe('a note', () => {
  it('is drawn as what it says it is, not as a quote with the mark in it', async () => {
    await draw('> [!WARNING]\n> This deletes `data/`.\n>\n> - Back it up\n\nThen go on.')
    const [note] = all('[role="note"]')
    expect(note!.dataset['kind']).toBe('warning')
    expect(note!.firstElementChild!.textContent).toBe('Warning')
    expect(note!.textContent).toBe('WarningThis deletes data/.Back it up')
    expect(host.textContent).not.toContain('[!')
    expect(all('blockquote')).toHaveLength(0)
    expect(host.querySelector('.yl-md')!.lastElementChild!.textContent).toBe('Then go on.')
  })

  it.each(['Note', 'Tip', 'Important', 'Warning', 'Caution'])('knows %s', async (name) => {
    await draw(`> [!${name.toUpperCase()}] In one line.`)
    expect(all('[role="note"]').map((note) => note.textContent)).toEqual([`${name}In one line.`])
  })

  it('leaves a quote, and a mark nobody knows, as they were', async () => {
    await draw('> As he said.\n\nText\n\n> [!SPOILER]\n> The end.')
    expect(all('[role="note"]')).toHaveLength(0)
    expect(all('blockquote').map((quote) => quote.textContent)).toEqual([
      'As he said.',
      '[!SPOILER]\nThe end.',
    ])
  })

  it('never shows half a mark while it is written', async () => {
    const whole = 'Look:\n\n> [!CAUTION]\n> Gone for good.'
    for (let at = 1; at <= whole.length; at++) {
      await draw(whole.slice(0, at), true)
      expect(host.textContent).not.toContain('[')
    }
    expect(all('[role="note"]').map((note) => note.textContent)).toEqual(['CautionGone for good.'])
  })
})

describe('a table', () => {
  const TABLE = [
    '| Step | Time | Kept |',
    '| --- | --- | :--: |',
    '| **Build** | 1.5 s | yes |',
    '| `test` | 12 s | no |',
  ].join('\n')
  const aligns = () => all('th').map((cell) => cell.dataset['align'])

  it('sets its figures from the right and the rest as it says', async () => {
    await draw(TABLE)
    expect(aligns()).toEqual([undefined, 'end', 'center'])
    expect(all('td').map((cell) => cell.dataset['align'])).toEqual([
      undefined,
      'end',
      'center',
      undefined,
      'end',
      'center',
    ])
  })

  it('does not move a column for a cell still being written', async () => {
    const files = '| Folder | Size |\n| --- | --- |\n| src | 12 files |'
    for (let at = files.indexOf('| src'); at <= files.length; at++) {
      await draw(files.slice(0, at), true)
      expect(aligns()).toEqual([undefined, undefined])
    }
  })

  it('is copied with its columns, and says so only once it is', async () => {
    await draw(TABLE)
    const copy = all('[aria-label="Copy table"]')[0]!
    clipboard.refuse = true
    await act(async () => copy.click())
    expect(copy.textContent).toBe('Copy')
    clipboard.refuse = false
    await act(async () => copy.click())
    expect(clipboard.text).toBe('Step\tTime\tKept\nBuild\t1.5 s\tyes\ntest\t12 s\tno')
    expect(copy.textContent).toBe('Copied')
  })
})
