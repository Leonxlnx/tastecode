// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Changes } from '../../host'

const CHANGES: Changes = {
  repo: true,
  root: 'E:/work/app',
  branch: 'feature',
  files: [{ file: 'src/app.ts', status: 'modified', added: 2, removed: 1 }],
}
// Lines 1-5 of the new file: 1 and 2 unchanged, old 3 removed, new 3 and 4 added, 5 unchanged.
const PATCH = [
  '@@ -1,4 +1,5 @@',
  ' export function start() {',
  "   const name = 'app'",
  '-  return name',
  '+  const total = items.length',
  '+  return total',
  ' }',
].join('\n')
/** What the host answers for the file's diff; a test can swap it. */
const diff = { patch: PATCH }
/** The chat's folder: the repository's root unless a test moves it. */
const folder = { cwd: CHANGES.root }

/** The chat on the card, and those who follow it (the store's subscription). */
const chat = { current: 'c1' as string | null, followers: new Set<() => void>() }
const turnTo = async (id: string | null) => {
  chat.current = id
  await act(async () => chat.followers.forEach((follower) => follower()))
  await settle()
}
const sent: { chat: string | null; parts: unknown; setup: unknown }[] = []
const SETUP = { agent: 'codex', model: '', effort: 'medium', mode: 'ask' }

vi.mock('../../host', () => ({
  host: { engine: false, available: true },
  readChanges: async () => CHANGES,
  readPatch: async () => ({ patch: diff.patch }),
  request: async () => ({}),
}))
vi.mock('../../chat/store', async () => {
  const { useSyncExternalStore } = await import('react')
  const follow = (follower: () => void) => {
    chat.followers.add(follower)
    return () => chat.followers.delete(follower)
  }
  return {
    useCurrentChat: () => useSyncExternalStore(follow, () => chat.current),
    useSummary: (id: string | null) =>
      id ? { id, cwd: folder.cwd, title: 'A chat', state: 'idle' } : null,
    useChatInfo: (id: string | null) => (id ? { setup: SETUP } : null),
    sendMessage: (to: string | null, parts: unknown, setup: unknown) => {
      sent.push({ chat: to, parts, setup })
      return to ?? 'new'
    },
  }
})
vi.mock('../../workspace', () => ({
  useWorkspace: () => ({}),
  projectOf: () => ({ id: '', name: '', path: '', opened: false }),
  openFolder: async () => {},
  placeName: (path: string) => path,
}))
vi.mock('../../flip', () => ({ snapshot: () => null, play: () => {} }))
// The running mark's dots are drawn by a worker the test page doesn't have.
vi.mock('../../running', () => ({ drawRunning: () => () => {} }))
// Hints open as popovers, which the test page doesn't draw.
vi.mock('../../Tip', () => ({ Tip: () => null }))

const { ChangesPane } = await import('../../panel/Changes')
const { REVIEW_WORDS } = await import('./Review')

let root: Root
let place: HTMLDivElement
const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 0)))
const $ = <T extends Element = HTMLElement>(selector: string) =>
  place.querySelector<T & Element>(selector)
const $$ = (selector: string) => [...place.querySelectorAll<HTMLElement>(selector)]
const button = (words: string) =>
  $$('button').find((one) => one.textContent === words || one.getAttribute('aria-label') === words)
const draw = async () => {
  await act(async () => root.render(<ChangesPane active close={() => {}} open={() => {}} />))
  await settle()
}
/** Opens src/app.ts's diff. */
const unfold = async () => {
  await act(async () => $('.yl-chg__row')!.click())
  await settle()
}
/** A line's number pressed from the keyboard (a click with no pointer). */
const number = (n: number, mods: MouseEventInit = {}) =>
  act(async () => {
    button(`Comment on line ${n}`)!.dispatchEvent(
      new MouseEvent('click', { bubbles: true, detail: 0, ...mods }),
    )
  })
async function type(field: HTMLTextAreaElement, text: string) {
  const proto = Object.getPrototypeOf(field) as object
  await act(async () => {
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(field, text)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
const press = (target: Element, key: string, mods: KeyboardEventInit = {}) =>
  act(async () => {
    target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, ...mods }))
  })
const click = (target: Element | undefined | null) =>
  act(async () => {
    ;(target as HTMLElement).click()
  })
const field = () => $<HTMLTextAreaElement>('.f-review-box textarea')!
const kept = () => JSON.parse(localStorage.getItem('yolren.review') ?? '{}') as Record<string, any>

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  localStorage.clear()
  // As when another window clears the storage: the review store reads it again.
  window.dispatchEvent(new StorageEvent('storage', { key: null }))
  sent.length = 0
  diff.patch = PATCH
  folder.cwd = CHANGES.root
  chat.current = 'c1'
  place = document.createElement('div')
  document.body.append(place)
  root = createRoot(place)
})
afterEach(async () => {
  await act(async () => root.unmount())
  place.remove()
})

describe('comments on lines in Changes', () => {
  it('a line’s number opens a box under it; Enter keeps the comment', async () => {
    await draw()
    await unfold()
    expect($$('.f-review-n').map((one) => one.textContent)).toEqual(['1', '2', '3', '3', '4', '5'])
    await number(4)
    const box = $('.f-review-box')!
    expect(box.querySelector('.f-review-where')?.textContent).toBe('Line 4')
    // Under line 4 (the second added line), its range shaded.
    expect(box.previousElementSibling?.textContent).toContain('return total')
    expect($$('.yl-diff__line[data-picked]').map((one) => one.textContent)).toEqual([
      '4+  return total',
    ])
    expect(document.activeElement).toBe(field())
    expect(button('Comment')!.hasAttribute('disabled')).toBe(true)
    await type(field(), 'Return the count instead')
    await press(field(), 'Enter')
    expect($('.f-review-box')).toBeNull()
    expect($('.f-review-card .f-review-text')?.textContent).toBe('Return the count instead')
    expect($('.f-review-card .f-review-where')?.textContent).toBe('Line 4')
    expect($('.f-review-bar')?.textContent).toContain('1 comment')
    expect(kept().c1.comments).toMatchObject([
      {
        file: 'src/app.ts',
        text: 'Return the count instead',
        lines: [{ kind: 'add', n: 4, text: '  return total' }],
      },
    ])
  })

  it('Shift with another number widens the box to a range; Shift Enter is a new line', async () => {
    await draw()
    await unfold()
    await number(2)
    await number(4, { shiftKey: true })
    expect($('.f-review-box .f-review-where')?.textContent).toBe('Lines 2–4')
    expect($$('.yl-diff__line[data-picked]')).toHaveLength(4)
    await press(field(), 'Enter', { shiftKey: true })
    expect($('.f-review-box')).not.toBeNull()
    await type(field(), 'Why a new name?')
    await click(button('Comment'))
    expect(kept().c1.comments[0].lines).toEqual([
      { kind: 'ctx', n: 2, text: "  const name = 'app'" },
      { kind: 'del', n: 3, text: '  return name' },
      { kind: 'add', n: 3, text: '  const total = items.length' },
      { kind: 'add', n: 4, text: '  return total' },
    ])
  })

  /** The diff is read again, as it is every few seconds. */
  const again = async (patch: string) => {
    diff.patch = patch
    await act(async () => window.dispatchEvent(new Event('focus')))
    await settle()
    await settle()
  }

  it('the open box stays with its lines when the diff changes above them', async () => {
    await draw()
    await unfold()
    await number(4)
    await type(field(), 'Return the count')
    field().setSelectionRange(3, 3)
    await again(PATCH.replace('+  const total', '+  // Counted anew.\n+  const total'))
    expect($('.f-review-box .f-review-where')?.textContent).toBe('Line 5')
    expect($('.f-review-box')!.previousElementSibling?.textContent).toContain('return total')
    expect($$('.yl-diff__line[data-picked]').map((one) => one.textContent)).toEqual([
      '5+  return total',
    ])
    // Typing goes on where it was.
    expect(document.activeElement).toBe(field())
    expect([field().value, field().selectionStart]).toEqual(['Return the count', 3])
    await press(field(), 'Enter')
    expect(kept().c1.comments).toMatchObject([
      { text: 'Return the count', lines: [{ kind: 'add', n: 5, text: '  return total' }] },
    ])
  })

  it('a box moved with its lines never takes the focus from another field', async () => {
    const other = document.createElement('input')
    document.body.append(other)
    await draw()
    await unfold()
    await number(5)
    await act(async () => other.focus())
    await again(PATCH.replace('+  return total', '+  return total\n+  // }'))
    expect($('.f-review-box .f-review-where')?.textContent).toBe('Line 6')
    expect(document.activeElement).toBe(other)
    other.remove()
  })

  it('keeps the box with the lines it was about once they are changed', async () => {
    await draw()
    await unfold()
    await number(3)
    await number(4, { shiftKey: true })
    const about = [
      { kind: 'del', n: 3, text: '  return name' },
      { kind: 'add', n: 3, text: '  const total = items.length' },
      { kind: 'add', n: 4, text: '  return total' },
    ]
    await type(field(), 'Count them here')
    await again(PATCH.replace('+  const total = items.length\n+  return total', '+  return 0'))
    expect(field().value).toBe('Count them here')
    expect($('.f-review-box .f-review-where')?.textContent).toBe('Lines 3–4 · changed since')
    expect($$('.yl-diff__line[data-picked]')).toHaveLength(0)
    await press(field(), 'Enter')
    expect(kept().c1.comments).toMatchObject([{ text: 'Count them here', lines: about }])
  })

  it('tells equal lines apart by the lines around them', async () => {
    const twice = ['@@ -0,0 +1,6 @@', '+a', '+same', '+b', '+c', '+same', '+d'].join('\n')
    diff.patch = twice
    await draw()
    await unfold()
    await number(5)
    await again(twice.replace('+a', '+one\n+two\n+three\n+a'))
    expect($('.f-review-box .f-review-where')?.textContent).toBe('Line 8')
  })

  it('Esc lets the box go and keeps nothing', async () => {
    await draw()
    await unfold()
    await number(1)
    await type(field(), 'Never mind')
    await press(field(), 'Escape')
    expect($('.f-review-box')).toBeNull()
    expect($('.f-review-card')).toBeNull()
    expect($('.f-review-bar')).toBeNull()
    expect(localStorage.getItem('yolren.review')).toBeNull()
  })

  it('a kept comment can be edited and removed', async () => {
    await draw()
    await unfold()
    await number(5)
    await type(field(), 'First words')
    await press(field(), 'Enter')
    await click(button('Edit'))
    expect($('.f-review-card')).toBeNull()
    expect(field().value).toBe('First words')
    await type(field(), 'Better words')
    await press(field(), 'Enter')
    expect($('.f-review-card .f-review-text')?.textContent).toBe('Better words')
    expect(kept().c1.comments).toHaveLength(1)
    await click(button('Remove'))
    expect($('.f-review-card')).toBeNull()
    expect($('.f-review-bar')).toBeNull()
  })

  it('Send puts every comment in the chat as one message, then they’re gone', async () => {
    await draw()
    await unfold()
    await number(4)
    await type(field(), 'Return the count instead')
    await press(field(), 'Enter')
    // The removed line 3 (its number comes first; the added line 3 is next).
    await number(3)
    await type(field(), 'Was this line needed?')
    await press(field(), 'Enter')
    expect($('.f-review-bar')?.textContent).toContain('2 comments')
    await click(button('Send'))
    expect(sent).toEqual([
      {
        chat: 'c1',
        parts: [
          {
            text: [
              'Address my 2 comments on these changes, one by one:',
              '',
              'src/app.ts:3 (removed)',
              '> -   return name',
              'Was this line needed?',
              '',
              'src/app.ts:4',
              '> +   return total',
              'Return the count instead',
            ].join('\n'),
          },
        ],
        setup: SETUP,
      },
    ])
    expect($('.f-review-card')).toBeNull()
    expect($('.f-review-bar')).toBeNull()
    expect(localStorage.getItem('yolren.review')).toBeNull()
  })

  it('a chat in a folder inside the repository gets paths from that folder', async () => {
    // Its agent works in src, where src/app.ts is app.ts.
    folder.cwd = 'E:\\work\\app\\src'
    await draw()
    await unfold()
    await number(4)
    await type(field(), 'Return the count instead')
    await press(field(), 'Enter')
    await click(button('Send'))
    expect(sent.map((one) => one.parts)).toEqual([
      [
        {
          text: [
            'Address my comment on these changes:',
            '',
            'app.ts:4',
            '> +   return total',
            'Return the count instead',
          ].join('\n'),
        },
      ],
    ])
  })

  it('Discard asks in place before the comments go', async () => {
    await draw()
    await unfold()
    await number(1)
    await type(field(), 'Keep or not')
    await press(field(), 'Enter')
    await click(button('Discard'))
    expect($('.f-review-bar')?.textContent).toContain('Discard 1 comment?')
    await click(button('Cancel'))
    expect($('.f-review-card')).not.toBeNull()
    await click(button('Discard'))
    await click($$('.f-review-bar button').find((one) => one.textContent === 'Discard'))
    expect($('.f-review-card')).toBeNull()
    expect($('.f-review-bar')).toBeNull()
    expect(sent).toHaveLength(0)
  })

  // S04-08: "Discard these N comments?" was cut off at a 320 px panel.
  it('Discard asks in few words', () => {
    expect(REVIEW_WORDS.ask(1)).toBe('Discard 1 comment?')
    expect(REVIEW_WORDS.ask(12)).toBe('Discard 12 comments?')
  })

  it('a review stays with its chat: away to another and back, the comments are there', async () => {
    await draw()
    await unfold()
    await number(2)
    await type(field(), 'Stays with c1')
    await press(field(), 'Enter')
    await turnTo('c2')
    expect($('.f-review-card')).toBeNull()
    expect($('.f-review-bar')).toBeNull()
    await turnTo('c1')
    expect($('.f-review-card .f-review-text')?.textContent).toBe('Stays with c1')
    expect($('.f-review-bar')?.textContent).toContain('1 comment')
  })

  it('an open box stays with its chat: away and back, what was typed is still in it', async () => {
    await draw()
    await unfold()
    await number(4)
    await type(field(), 'Half a thought')
    await turnTo('c2')
    expect($('.f-review-box')).toBeNull()
    // The other chat's own box is its own.
    await number(2)
    await type(field(), 'For c2')
    await turnTo('c1')
    expect(field().value).toBe('Half a thought')
    expect($('.f-review-box .f-review-where')?.textContent).toBe('Line 4')
    // Back is not a click in the box: the focus stays where it was.
    expect(document.activeElement).not.toBe(field())
    await turnTo('c2')
    expect(field().value).toBe('For c2')
    expect($('.f-review-box .f-review-where')?.textContent).toBe('Line 2')
    await press(field(), 'Escape')
    await turnTo('c1')
    await type(field(), 'Half a thought, finished')
    await press(field(), 'Enter')
    expect(kept().c1.comments).toMatchObject([
      { text: 'Half a thought, finished', lines: [{ kind: 'add', n: 4 }] },
    ])
    expect(kept().c2).toBeUndefined()
    // Let go or kept, a box doesn't come back.
    await turnTo('c2')
    expect($('.f-review-box')).toBeNull()
    await turnTo('c1')
    expect($('.f-review-box')).toBeNull()
  })

  it('an open box is there again when its file is folded and opened', async () => {
    await draw()
    await unfold()
    await number(3)
    await type(field(), 'Still here')
    await unfold()
    // The fold lets the diff go once it has closed.
    await act(async () => new Promise((resolve) => setTimeout(resolve, 300)))
    expect($('.f-review-box')).toBeNull()
    await unfold()
    expect(field().value).toBe('Still here')
  })

  it('the count opens the files its comments are on', async () => {
    await draw()
    await unfold()
    await number(2)
    await type(field(), 'Look here')
    await press(field(), 'Enter')
    await unfold()
    expect($('.yl-chg__row')?.getAttribute('aria-expanded')).toBe('false')
    await click(button('1 comment'))
    await settle()
    expect($('.yl-chg__row')?.getAttribute('aria-expanded')).toBe('true')
  })

  it('a comment whose file left Changes is drawn after the list, saying its file', async () => {
    const files = CHANGES.files
    try {
      await draw()
      await unfold()
      await number(4)
      await type(field(), 'Return the count instead')
      await press(field(), 'Enter')
      expect($('.f-review-left')).toBeNull()
      // The file is committed: Changes lists nothing, the comment is still pending.
      CHANGES.files = []
      await click(button('Refresh'))
      await settle()
      expect($('.yl-chg__row')).toBeNull()
      // "No changes" still says so, held to its own height so the comment shows under it.
      expect($('.yl-empty__title')?.textContent).toBe('No changes')
      expect($('.yl-empty')?.parentElement?.className).toBe('')
      expect($('.f-review-bar')?.textContent).toContain('1 comment')
      const card = $('.f-review-left .f-review-card')!
      expect(card.querySelector('.f-review-text')?.textContent).toBe('Return the count instead')
      expect(card.querySelector('.f-review-where')?.textContent).toBe('src/app.ts · Line 4')
      // Edit and Remove work as under a line.
      await click(button('Edit'))
      await type(field(), 'Return the count')
      await press(field(), 'Enter')
      expect($('.f-review-left .f-review-text')?.textContent).toBe('Return the count')
      expect(kept().c1.comments[0].text).toBe('Return the count')
      await click(button('Remove'))
      expect($('.f-review-left')).toBeNull()
      expect($('.f-review-bar')).toBeNull()
    } finally {
      CHANGES.files = files
    }
  })

  it('a comment moves after the list when its file leaves Changes, and back when it returns', async () => {
    const files = CHANGES.files
    try {
      await draw()
      await unfold()
      await number(2)
      await type(field(), 'On a file still here')
      await press(field(), 'Enter')
      CHANGES.files = [{ file: 'src/other.ts', status: 'modified', added: 1, removed: 0 }]
      await click(button('Refresh'))
      await settle()
      expect($$('.f-review-left .f-review-text').map((one) => one.textContent)).toEqual([
        'On a file still here',
      ])
      // The file is back in Changes: the comment goes back under its line, not after the list.
      CHANGES.files = files
      await click(button('Refresh'))
      await settle()
      expect($('.f-review-left')).toBeNull()
    } finally {
      CHANGES.files = files
    }
  })

  it('with no chat on the card, numbers stay numbers', async () => {
    chat.current = null
    await draw()
    // No chat: Changes shows no folder, so there's no diff; the pane's own words say so.
    expect($('.f-review-n')).toBeNull()
    expect($('.f-review-bar')).toBeNull()
  })
})

describe('the diff in Changes', () => {
  it('the newline that ends a patch is not a line of the file', async () => {
    // As git gives it: every line, the last one too, ends with a newline.
    diff.patch = `${PATCH}\n`
    await draw()
    await unfold()
    expect($$('.yl-diff__line')).toHaveLength(7)
    expect($$('.f-review-n').map((one) => one.textContent)).toEqual(['1', '2', '3', '3', '4', '5'])
    expect(button('Comment on line 6')).toBeUndefined()
  })

  it('an empty unchanged line written without its space is still a line', async () => {
    // git with diff.suppressBlankEmpty writes an empty unchanged line as nothing at all.
    diff.patch = ['@@ -1,3 +1,3 @@', ' first', '', '-old', '+new', ''].join('\n')
    await draw()
    await unfold()
    expect($$('.f-review-n').map((one) => one.textContent)).toEqual(['1', '2', '3', '3'])
  })
})
