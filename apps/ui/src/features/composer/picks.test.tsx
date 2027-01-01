// @vitest-environment happy-dom
import type { ResourceItem } from '@yolren/contracts'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const item = (token: string, extra: Partial<ResourceItem> = {}): ResourceItem => ({
  id: token.slice(1),
  name: token.slice(1),
  token,
  description: '',
  scope: 'Personal',
  ...extra,
})
const list = (kind: 'skills' | 'servers', ...items: ResourceItem[]) => ({
  cwd: 'E:/p',
  agent: 'codex',
  kind,
  items,
})

let picks: typeof import('./picks')
let chips: typeof import('./pick-chip')
/** As a window that was just opened: only what is kept in its storage is known. */
const open = async () => {
  vi.resetModules()
  picks = await import('./picks')
  chips = await import('./pick-chip')
}
// The first time it also reads the app's icons, which a busy computer takes its time over.
beforeEach(async () => {
  localStorage.clear()
  await open()
}, 60_000)

const github = item('@github', {
  name: 'GitHub',
  address: 'https://api.githubcopilot.com/mcp/',
  tools: [{ name: 'create_issue', token: '@github:create_issue', description: 'Opens one' }],
})

describe('what a name in the words stands for', () => {
  it('is known from the lists, a server’s tools with it', () => {
    picks.learn(list('servers', github))
    expect(picks.picksIn('ask @github, then @github:create_issue.')).toMatchObject([
      { token: '@github', at: 4, look: { kind: 'server', name: 'GitHub' } },
      { token: '@github:create_issue', look: { kind: 'tool', of: 'GitHub' } },
    ])
    expect(picks.picksIn('ask @gitlab')).toEqual([])
  })

  it('is still known after a restart once it was sent, the latest first', async () => {
    picks.learn(list('servers', github))
    picks.learn(list('skills', item('$pdf'), item('$tidy')))
    picks.used('use $pdf on @github')
    picks.used('no names in here')
    picks.used('$pdf again')
    await open()
    expect(picks.usedLately()).toEqual(['$pdf', '@github'])
    expect(picks.lookOf('@github')).toMatchObject({ kind: 'server', name: 'GitHub' })
    expect(picks.lookOf('$tidy')).toBeUndefined()
  })

  it('has a mark where its company is known, and a skill of nobody’s the skills’ own', () => {
    picks.learn(list('servers', github, item('@mine')))
    expect(picks.markFor(picks.lookOf('@github')!)).toBeTruthy()
    expect(picks.markFor(picks.lookOf('@mine')!)).toContain('data:image/svg+xml')
    expect(picks.markFor({ kind: 'skill', name: 'tidy' })).toBeUndefined()
  })
})

describe('words with names in them', () => {
  const drawn = (text: string) => {
    const box = document.createElement('div')
    box.innerHTML = renderToStaticMarkup(<p>{chips.withPicks(text)}</p>)
    return box
  }

  it('are drawn with chips, and read, copied and searched as they were written', () => {
    picks.learn(list('servers', github, item('@Google Drive', { token: '@"Google Drive"' })))
    const words = 'ask @github about @github:create_issue (or @"Google Drive").'
    const box = drawn(words)
    expect(box.textContent).toBe(words)
    expect([...box.querySelectorAll('.yl-pick')].map((chip) => chip.textContent)).toEqual([
      '@github',
      '@github:create_issue',
      '@"Google Drive"',
    ])
    // What is seen of them.
    for (const quiet of box.querySelectorAll('.yl-pick__quiet')) quiet.remove()
    const seen = (chip: Element) =>
      chip.textContent || chip.querySelector<HTMLElement>('.yl-pick__called')?.dataset['name']
    expect([...box.querySelectorAll('.yl-pick')].map(seen)).toEqual([
      'GitHub',
      'create_issue',
      'Google Drive',
    ])
  })

  it('stay plain where nothing in them is known', () => {
    expect(chips.withPicks('costs $5, ask @someone')).toBe('costs $5, ask @someone')
  })
})

describe('the chips in the box', () => {
  const boxWith = (...texts: string[]) => {
    const box = document.createElement('div')
    for (const text of texts) box.append(text)
    document.body.append(box)
    return box
  }
  const caretIn = (node: Node, at: number) => {
    const range = document.createRange()
    range.setStart(node, at)
    getSelection()!.removeAllRanges()
    getSelection()!.addRange(range)
  }
  const named = (box: HTMLElement) =>
    [...box.querySelectorAll<HTMLElement>('.yl-inline')].map((chip) => chip.dataset['words'])

  it('take the place of their words, the caret staying where it was', () => {
    picks.learn(list('skills', item('$pdf'), item('$tidy')))
    const box = boxWith('use $pdf and $tidy here')
    caretIn(box.firstChild!, 21)
    chips.drawPicks(box)
    expect(named(box)).toEqual(['$pdf', '$tidy'])
    expect(box.textContent).toBe('use $pdf and $tidy here')
    const caret = getSelection()!.getRangeAt(0)
    expect([caret.startContainer.textContent, caret.startOffset]).toEqual([' here', 3])
  })

  it('leave the one being typed alone, unless the words came whole', () => {
    picks.learn(list('skills', item('$pdf')))
    const box = boxWith('use $pdf')
    caretIn(box.firstChild!, 8)
    chips.drawPicks(box)
    expect(named(box)).toEqual([])
    chips.drawPicks(box, true)
    expect(named(box)).toEqual(['$pdf'])
    // Behind the last one there is a place to go on writing.
    expect(box.textContent).toBe('use $pdf ')
    expect(getSelection()!.getRangeAt(0).startOffset).toBe(1)
  })

  it('go in as a step Undo knows, while the box is written in, and are drawn in full', () => {
    picks.learn(list('skills', item('$pdf')))
    const box = boxWith('use $pdf now')
    box.tabIndex = 0
    box.contentEditable = 'plaintext-only'
    box.focus()
    caretIn(box.firstChild!, 12)
    const asked: string[] = []
    const was = document.execCommand
    document.execCommand = ((command: string, _ui: boolean, html: string) => {
      asked.push(`${command} ${box.contentEditable}`)
      const range = getSelection()!.getRangeAt(0)
      range.deleteContents()
      range.insertNode(range.createContextualFragment(html))
      return true
    }) as typeof document.execCommand
    chips.drawPicks(box)
    document.execCommand = was
    // The box takes markup for this one step only.
    expect(asked).toEqual(['insertHTML true'])
    expect(box.contentEditable).toBe('plaintext-only')
    expect(box.textContent).toBe('use $pdf now')
    expect(box.querySelector('.yl-inline .yl-inline__lead')).not.toBeNull()
    const caret = getSelection()!.getRangeAt(0)
    expect([caret.startContainer.textContent, caret.startOffset]).toEqual([' now', 4])
  })

  it('say what it is called where its words are its id', () => {
    picks.learn(list('servers', github))
    const box = boxWith('ask @github now')
    chips.drawPicks(box)
    expect(box.textContent).toBe('ask @github now')
    expect(box.querySelector<HTMLElement>('.yl-pick__called')?.dataset['name']).toBe('GitHub')
  })

  it('don’t begin in the middle of a word that was split', () => {
    picks.learn(list('skills', item('$pdf')))
    const box = boxWith('US', '$pdf now')
    chips.drawPicks(box)
    expect(named(box)).toEqual([])
  })
})
