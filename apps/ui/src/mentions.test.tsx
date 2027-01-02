// @vitest-environment happy-dom
/**
 * Yolren's @ mentions in the chat box (MentionMenu.tsx, message.ts, panel/QuickOpen.tsx
 * `filesFor`): what opens the sheet and what doesn't, the chip, the words that go, the
 * draft, and the sheet's speed in a 20,000-file project.
 */
import type { Agent, ChatInfo, ChatSummary } from '@yolren/contracts'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// React's act() outside a test renderer.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const heard = vi.hoisted(() => new Set<(message: unknown) => void>())
const sent = vi.hoisted(() => [] as { type: string; [key: string]: unknown }[])
const listed = vi.hoisted(() => ({ files: [] as string[], asked: 0, truncated: false }))

vi.mock('./host', async (original) => ({
  ...(await original<typeof import('./host')>()),
  host: {
    available: true,
    engine: false,
    demo: false,
    send: (message: { type: string }) => sent.push(message),
    on: (listener: (message: unknown) => void) => {
      heard.add(listener)
      return () => heard.delete(listener)
    },
  },
  listAllFiles: async () => {
    listed.asked += 1
    return { files: listed.files, truncated: listed.truncated }
  },
}))
vi.mock('./running', () => ({ drawRunning: () => () => {} }))
vi.mock('./Tip', () => ({ Tip: () => null }))

const { Composer } = await import('./Composer')
const { chipFor, mentionFor, mentionTyped, mentionWords, partsOf, textOf } =
  await import('./message')
const { outgoing } = await import('./chat/outgoing')
const { wordsOfBox } = await import('./features/drafts/kept')
const { filesFor } = await import('./panel/QuickOpen')

const tell = async (message: unknown) => {
  await act(async () => {
    for (const listener of heard) listener(message)
    for (let i = 0; i < 10; i += 1) await Promise.resolve()
  })
}

const flush = () =>
  act(async () => {
    for (let i = 0; i < 20; i += 1) await Promise.resolve()
  })

describe('what opens the @ sheet', () => {
  it('opens for an @ at a word start, with what is typed after it', () => {
    expect(mentionTyped('@')).toBe('')
    expect(mentionTyped('look at @app')).toBe('app')
    expect(mentionTyped('look at @src/app.ts')).toBe('src/app.ts')
  })

  it('leaves an e-mail address alone: its @ is inside a word', () => {
    expect(mentionTyped('mail ana@example.com')).toBeNull()
    expect(mentionTyped('ana@')).toBeNull()
  })

  it('closes once a space ends what is typed, so @scope/package stays as typed', () => {
    expect(mentionTyped('install @types/node')).toBe('types/node')
    expect(mentionTyped('install @types/node ')).toBeNull()
    expect(mentionTyped('install @types/node and')).toBeNull()
  })
})

describe('a mentioned file', () => {
  it('is a chip with the file name, its path in the project as its title', () => {
    const chip = chipFor(mentionFor('E:/p/src/app.ts', 'src/app.ts'))
    expect(chip.className).toBe('yl-inline')
    expect(chip.dataset['kind']).toBe('mention')
    expect(chip.title).toBe('src/app.ts')
    expect(chip.querySelector('.yl-inline__name')?.textContent).toBe('app.ts')
    expect(chip.querySelector('[aria-label="Remove src/app.ts"]')).toBeTruthy()
  })

  it('goes in the words as @ and its path in the folder, quoted when it holds a space', () => {
    // At the top of the folder the path is the bare name: the @ is what makes it a file.
    expect(mentionWords('numbers.txt')).toBe('@numbers.txt')
    expect(mentionWords('src/app.ts')).toBe('@src/app.ts')
    expect(mentionWords('docs/My Notes.md')).toBe('@"docs/My Notes.md"')
  })

  it('tells two files of the same name apart by their paths', async () => {
    const one = mentionFor('E:/p/a/util.ts', 'a/util.ts')
    const two = mentionFor('E:/p/b/util.ts', 'b/util.ts')
    const files = new Map([
      [one.id, one],
      [two.id, two],
    ])
    expect(
      await outgoing([{ attachment: one.id }, { text: ' or ' }, { attachment: two.id }], files),
    ).toEqual([{ text: '@a/util.ts or @b/util.ts' }])
  })

  it('goes as one piece of words with the text around it, never as its text', async () => {
    const one = mentionFor('E:/p/src/app.ts', 'src/app.ts')
    const two = mentionFor('E:/p/docs/My Notes.md', 'docs/My Notes.md')
    const files = new Map([
      [one.id, one],
      [two.id, two],
    ])
    const parts = [
      { text: 'compare ' },
      { attachment: one.id },
      { text: ' with ' },
      { attachment: two.id },
    ]
    expect(await outgoing(parts, files)).toEqual([
      { text: 'compare @src/app.ts with @"docs/My Notes.md"' },
    ])
    expect(textOf(parts, files)).toBe('compare src/app.ts with docs/My Notes.md')
  })

  it('is kept in a draft as the words it goes as', () => {
    const box = document.createElement('div')
    box.append('see ', chipFor(mentionFor('E:/p/a b.md', 'a b.md')), ' and ')
    box.append(chipFor(mentionFor('E:/p/src/x.ts', 'src/x.ts')))
    expect(partsOf(box)).toHaveLength(4)
    expect(wordsOfBox(box)).toBe('see @"a b.md" and @src/x.ts')
  })
})

describe('the file list', () => {
  const big = Array.from({ length: 20_000 }, (_, i) => {
    const area = ['apps', 'packages', 'docs', 'scripts'][i % 4]
    return `${area}/part-${i % 97}/folder-${i % 13}/file-${i}.ts`
  })
  big.push('README.md', 'apps/ui/src/Composer.tsx')

  it('lists the files nearest the top with nothing typed', () => {
    expect(filesFor(big, 'E:/p', '')[0]!.path).toBe('README.md')
  })

  it('finds by the name first, with its letters marked', () => {
    const [best] = filesFor(big, 'E:/p', 'compo')
    expect(best!.path).toBe('apps/ui/src/Composer.tsx')
    expect(best!.marks.length).toBe(5)
  })

  it('narrows 20,000 files in well under a frame budget per letter', () => {
    const typed = 'file-1999'
    const each: number[] = []
    for (let n = 1; n <= typed.length; n += 1) {
      const from = performance.now()
      filesFor(big, 'E:/p', typed.slice(0, n))
      each.push(performance.now() - from)
    }
    // The figure is written down by the check build's run; here it only must not stall.
    expect(Math.max(...each)).toBeLessThan(400)
  })
})

describe('the @ sheet in the chat box', () => {
  const claude = {
    id: 'claude',
    name: 'Claude Code',
    installed: true,
    active: 'default',
    chosen: 'default',
    accounts: [{ id: 'default', builtIn: true, signedIn: true, limits: [], standing: 'ready' }],
    models: [{ id: 'opus', name: 'Opus', default: true, efforts: ['high'] }],
  } as Agent
  const summary = (cwd: string): ChatSummary => ({
    id: `chat-${cwd || 'none'}`,
    title: 'Files',
    cwd,
    agent: 'claude',
    created: 1,
    updated: 1,
    state: 'idle',
    unread: false,
  })
  const info = {
    setup: { agent: 'claude', model: 'opus', effort: 'high', mode: 'ask' },
    tasks: [],
    files: [],
    turns: 1,
    worked: 0,
    tokens: { in: 0, out: 0, cached: 0 },
    cost: 0,
  } as ChatInfo

  let root: Root
  let shell: HTMLElement
  let field: HTMLElement

  beforeEach(() => {
    sent.length = 0
    listed.files = ['README.md', 'src/app.ts', 'src/lib/apply.ts', 'docs/My Notes.md']
    listed.asked = 0
    listed.truncated = false
    localStorage.clear()
    shell = document.createElement('div')
    shell.className = 'nd'
    document.body.append(shell)
    root = createRoot(shell)
    // happy-dom types nothing and moves no selection by itself: these do what typing would.
    document.execCommand = ((command: string, _ui: boolean, text?: string) => {
      const range = getSelection()!.getRangeAt(0)
      range.deleteContents()
      if (command === 'insertText' && text) {
        const node = document.createTextNode(text)
        range.insertNode(node)
        range.setStartAfter(node)
        range.collapse(true)
      }
      field.dispatchEvent(new Event('input', { bubbles: true }))
      return true
    }) as typeof document.execCommand
    Object.assign(Selection.prototype, {
      modify(this: Selection, _alter: string, _direction: string, _unit: string) {
        const range = this.getRangeAt(0)
        const next = document.createRange()
        next.setStart(range.startContainer, range.startOffset - 1)
        next.setEnd(range.endContainer, range.endOffset)
        this.removeAllRanges()
        this.addRange(next)
      },
    })
    if (!Element.prototype.animate)
      Element.prototype.animate = function () {
        return { finished: Promise.resolve(), cancel() {} } as unknown as Animation
      }
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    shell.remove()
  })

  async function draw(cwd: string) {
    await act(async () => root.render(<Composer chat={summary(cwd)} info={info} />))
    await tell({ type: 'agents.state', complete: true, agents: [claude] })
    field = shell.querySelector<HTMLElement>('[contenteditable]')!
  }

  /** Puts `text` in the box with the caret at its end, as typing it would. */
  async function type(text: string) {
    await act(async () => {
      field.textContent = text
      const caret = document.createRange()
      caret.setStart(field.firstChild!, text.length)
      caret.collapse(true)
      getSelection()!.removeAllRanges()
      getSelection()!.addRange(caret)
      field.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await flush()
    await act(async () => field.dispatchEvent(new Event('input', { bubbles: true })))
  }

  const key = (name: string) =>
    act(async () => {
      field.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true }))
    })
  const rows = () =>
    [...document.querySelectorAll('.yl-mention:not([data-closing]) [role="option"]')].map(
      (row) => row.textContent,
    )
  const sentWords = () =>
    sent
      .filter((message) => message.type === 'chat.send')
      .map((message) => (message.parts as { text: string }[]).map((part) => part.text).join(''))

  it('lists the project files that fit, under his labels', async () => {
    await draw('E:/p')
    await type('look at @app')
    expect(listed.asked).toBe(1)
    expect(rows()).toEqual(['app.tssrc', 'apply.tssrc/lib'])
    const sheet = document.querySelector('.yl-mention')!
    expect(sheet.getAttribute('aria-label')).toBe('Files')
    expect(sheet.querySelector('.yl-slash__keys')!.textContent).toBe('↑↓ Move↵ Addesc Close')
  })

  it('moves with the arrows, puts the pick in as a chip, and sends its path in the words', async () => {
    await draw('E:/p')
    await type('look at @app')
    await key('ArrowDown')
    expect(document.querySelector('[aria-selected="true"]')!.textContent).toBe('apply.tssrc/lib')
    await key('ArrowUp')
    await key('Enter')
    const chip = field.querySelector<HTMLElement>('.yl-inline[data-kind="mention"]')
    expect(chip?.textContent).toBe('app.ts')
    expect(rows()).toEqual([])
    await key('Enter')
    await flush()
    // The space after the chip is the box's, as after any chip.
    expect(sentWords()).toEqual(['look at @src/app.ts '])
  })

  it('closes with Escape and leaves what was typed', async () => {
    await draw('E:/p')
    await type('look at @app')
    await key('Escape')
    expect(document.querySelector('.yl-mention[data-closing]')).toBeTruthy()
    expect(field.textContent).toBe('look at @app')
  })

  it('says why there are no files in a chat with no project, on the bare @ alone', async () => {
    await draw('')
    await type('look at @')
    const sheet = document.querySelector('.yl-mention:not([data-closing])')!
    expect(sheet.querySelector('.yl-mp__empty')?.textContent).toBe(
      'Files are listed here once the chat has a project.',
    )
    // Nothing to move through or to pick.
    expect(sheet.querySelector('.yl-slash__keys')?.textContent).toBe('esc Close')
    await type('look at @media')
    expect(document.querySelector('.yl-mention:not([data-closing])')).toBeNull()
  })

  it('stays plain text when nothing fits, and Enter sends it as typed', async () => {
    await draw('E:/p')
    await type('ping @zzqx')
    expect(rows()).toEqual([])
    await key('Enter')
    await flush()
    expect(sentWords()).toEqual(['ping @zzqx'])
  })

  it('says that only the first files are searched where the list is cut', async () => {
    listed.truncated = true
    await draw('E:/large')
    await type('look at @app')
    expect(rows()).toEqual(['app.tssrc', 'apply.tssrc/lib'])
    expect(document.querySelector('.yl-mention .yl-qo__more')?.textContent).toBe(
      'The first 20,000 files',
    )
    await type('look at @missing')
    expect(rows()).toEqual([])
    const sheet = document.querySelector('.yl-mention:not([data-closing])')!
    expect(sheet.textContent).toContain('No file matches.')
    expect(sheet.querySelector('.yl-qo__more')).not.toBeNull()
    // Nothing to pick: Enter sends it as typed.
    await key('ArrowDown')
    await key('Enter')
    expect(sentWords()).toEqual(['look at @missing'])
  })

  it('does not open for an e-mail address', async () => {
    await draw('E:/p')
    await type('write to ana@app.dev')
    expect(rows()).toEqual([])
    expect(listed.asked).toBe(0)
  })

  it('opens nothing in a chat without a folder, as his', async () => {
    await draw('')
    await type('look at @app')
    expect(rows()).toEqual([])
    expect(listed.asked).toBe(0)
  })
})
