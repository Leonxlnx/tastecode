// @vitest-environment happy-dom
/**
 * `$` lists the skills and the MCP servers in one sheet (a typed @ lists files, MentionMenu.tsx):
 * a pick goes into the words, one that can't be used does the step that helps, and with nothing
 * to list it leads to where one is added.
 */
import type { ChatCommand, ResourceItem } from '@yolren/contracts'
import { act, useRef } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

vi.mock('./menu', () => ({ light: () => {} }))
vi.mock('./running', () => ({ drawRunning: () => () => {} }))
const asked = vi.hoisted(() => vi.fn())
const lists = vi.hoisted(() => ({ skills: [] as unknown[], servers: [] as unknown[] }))
vi.mock('./features/composer/resources', () => ({
  askResources: asked,
  useResources: (kind: 'skills' | 'servers') => ({ items: lists[kind], loading: false }),
}))
const did = vi.hoisted(() => ({
  serverDo: vi.fn(async () => ({ ok: true }) as object),
  openPage: vi.fn(),
  keepAgent: vi.fn(),
  askSettings: vi.fn(),
}))
vi.mock('./features/mcp/store', () => did)
vi.mock('./settingsAsk', () => ({ askSettings: did.askSettings }))

const { useResourceMenu } = await import('./ResourceMenu')
const { lookOf, usePicks } = await import('./features/composer/picks')

const item = (token: string, extra: Partial<ResourceItem> = {}): ResourceItem => ({
  id: token.slice(1),
  name: token.slice(1),
  token,
  description: `What ${token.slice(1)} does`,
  scope: 'Personal',
  ...extra,
})

let start: () => void = () => {}
// The folder the chat works in; null: a "No folder" chat.
let folder: string | null = 'E:/p'
let commands: ChatCommand[] = []

function Box() {
  const field = useRef<HTMLDivElement>(null)
  const form = useRef<HTMLFormElement>(null)
  const menu = useResourceMenu({
    field,
    form,
    cwd: folder,
    agent: 'claude',
    commands,
    place: () => {
      const range = document.createRange()
      range.selectNodeContents(field.current!)
      range.collapse(false)
      return range
    },
  })
  start = menu.start
  return (
    <form ref={form} className="nd">
      <div ref={field} contentEditable role="textbox" tabIndex={0} />
      {menu.menu}
    </form>
  )
}

let root: Root
let shell: HTMLElement
const field = () => shell.querySelector<HTMLElement>('[contenteditable]')!
const sheet = () => document.querySelector<HTMLElement>('.yl-slash:not([data-closing])')
const rows = () =>
  [...(sheet()?.querySelectorAll('[role="option"]') ?? [])].map(
    (row) => row.querySelector('.yl-slash__name')!.textContent,
  )
const row = (name: string) =>
  [...sheet()!.querySelectorAll<HTMLElement>('[role="option"]')].find(
    (one) => one.querySelector('.yl-slash__name')!.textContent === name,
  )!
const headings = () =>
  [...(sheet()?.querySelectorAll('.yl-slash__group') ?? [])].map((one) => one.textContent)
const lit = () =>
  sheet()?.querySelector('[aria-selected="true"] .yl-slash__name')?.textContent ?? null

beforeEach(async () => {
  folder = 'E:/p'
  commands = []
  for (const mock of [asked, ...Object.values(did)]) mock.mockClear()
  did.serverDo.mockResolvedValue({ ok: true })
  lists.skills = [item('$tidy'), item('$pdf')]
  lists.servers = [
    item('@linear', { off: 'Not signed in', fix: 'signIn' }),
    item('@github', { name: 'GitHub' }),
  ]
  shell = document.createElement('div')
  document.body.append(shell)
  root = createRoot(shell)
  await act(async () => root.render(<Box />))
  document.execCommand = ((command: string, _ui: boolean, text?: string) => {
    if (command !== 'insertText' || !text) return false
    const range = getSelection()!.getRangeAt(0)
    range.deleteContents()
    const node = document.createTextNode(text)
    range.insertNode(node)
    // As a browser leaves it: the caret in the typed text, at its end.
    const caret = document.createRange()
    caret.setStart(node, text.length)
    caret.collapse(true)
    getSelection()!.removeAllRanges()
    getSelection()!.addRange(caret)
    field().dispatchEvent(new Event('input', { bubbles: true }))
    return true
  }) as typeof document.execCommand
})

afterEach(async () => {
  await act(async () => root.unmount())
  shell.remove()
})

async function type(text: string, at = text.length) {
  await act(async () => {
    field().focus()
    field().textContent = text
    const caret = document.createRange()
    caret.setStart(field().firstChild!, at)
    caret.collapse(true)
    getSelection()!.removeAllRanges()
    getSelection()!.addRange(caret)
    field().dispatchEvent(new Event('input', { bubbles: true }))
  })
}
const press = async (key: string) => {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })
  await act(async () => field().dispatchEvent(event))
  return event.defaultPrevented
}

describe('$', () => {
  it('lists skills and MCP servers in one sheet, what can’t be used last', async () => {
    await type('use $')
    expect(headings()).toEqual(['Skills', 'MCP servers'])
    expect(rows()).toEqual(['tidy', 'pdf', 'GitHub', 'linear'])
    expect(row('linear').textContent).toContain('Not signed in')
    expect(asked.mock.calls.map(([kind]) => kind)).toEqual(['skills', 'servers'])
  })

  it('shows the servers at once under many skills, the rest of those behind one row', async () => {
    lists.skills = Array.from({ length: 9 }, (_, at) => item(`$skill-${at}`))
    await act(async () => root.render(<Box />))
    await type('$')
    const few = ['skill-0', 'skill-1', 'skill-2', 'skill-3']
    expect(rows()).toEqual([...few, '5 more', 'GitHub', 'linear'])
    for (let at = 0; at < 4; at += 1) await press('ArrowDown')
    expect(lit()).toBe('5 more')
    await press('Enter')
    expect(field().textContent).toBe('$')
    expect(rows()).toHaveLength(11)
    expect(lit()).toBe('skill-4')
    // Typing looks through all of them.
    await type('$skill-8')
    expect(rows()).toEqual(['skill-8'])
  })

  it('tells the box’s reader which row is lit', async () => {
    await type('$')
    const of = () => document.getElementById(field().getAttribute('aria-activedescendant')!)
    expect(of()?.textContent).toContain('tidy')
    await press('ArrowDown')
    expect(of()?.textContent).toContain('pdf')
    await press('Escape')
    expect(field().hasAttribute('aria-activedescendant')).toBe(false)
  })

  it('lists a skill the agent names only among its commands, and no other command', async () => {
    commands = [
      { name: 'release', description: 'Cuts a release', skill: true },
      { name: 'pdf', description: 'Listed already', skill: true },
      { name: 'compact', description: 'Shortens the chat' },
    ]
    await act(async () => root.render(<Box />))
    await type('$')
    expect(rows().slice(0, 3)).toEqual(['tidy', 'pdf', 'release'])
    await type('$rel')
    await press('Enter')
    expect(field().textContent).toBe('$release ')
  })

  it('lets two boxes know a skill of one name by different descriptions', async () => {
    const box = { current: null }
    /** As the chat box, drawn again whenever more names are known. */
    function Chat({ cwd, about }: { cwd: string; about: string }) {
      usePicks()
      const commands: ChatCommand[] = [{ name: 'ship', description: about, skill: true }]
      const place = () => document.createRange()
      useResourceMenu({ field: box, form: box, cwd, agent: 'claude', commands, place })
      return null
    }
    const draw = (one: [string, string], other: [string, string]) =>
      act(async () =>
        root.render([one, other].map(([cwd, about], at) => <Chat key={at} {...{ cwd, about }} />)),
      )
    const about = (cwd: string) => lookOf('$ship', { cwd, agent: 'claude', account: '' })?.about
    await draw(['E:/shop', 'Ships the shop'], ['E:/site', 'Ships the site'])
    expect([about('E:/shop'), about('E:/site')]).toEqual(['Ships the shop', 'Ships the site'])
    // In one project, while one of them still has the words from before they were changed.
    await draw(['E:/shop', 'Ships the shop'], ['E:/shop', 'Ships it all'])
    expect(about('E:/shop')).toBe('Ships it all')
  })

  it('goes on over a name that begins with another, and closes where a sentence ends', async () => {
    lists.skills = [item('$pdf'), item('$pdf-tools')]
    await type('$pdf-')
    expect(rows()).toEqual(['pdf-tools'])
    await type('$pdf.')
    expect(sheet()).toBeNull()
    await type('$pfd.')
    expect(sheet()!.textContent).toContain('No skill or MCP server by that name')
  })

  it('stays closed at a sentence’s end, though a description ends with the same name', async () => {
    lists.skills = [
      item('$pdf', { description: 'Works with PDF.' }),
      item('$sheets', { description: 'Makes tables and saves them as a PDF.' }),
    ]
    await type('send it as $pdf.')
    expect(sheet()).toBeNull()
    // Enter goes on to the box, which sends.
    expect(await press('Enter')).toBe(false)
    expect(field().textContent).toBe('send it as $pdf.')
    // A name that goes on from there is still found.
    lists.skills = [item('$pdf'), item('$pdf.tools')]
    await type('send it as $pdf')
    await type('send it as $pdf.')
    expect(rows()).toEqual(['pdf.tools'])
  })

  it('leaves a typed @ to the files', async () => {
    await type('look at @git')
    expect(sheet()).toBeNull()
  })

  it('lists only the skills in a chat with no folder', async () => {
    folder = null
    await act(async () => root.render(<Box />))
    await type('use $')
    expect(rows()).toEqual(['tidy', 'pdf'])
    expect(sheet()!.textContent).toContain('Pick a project to use its MCP servers')
    expect(asked.mock.calls).toEqual([['skills', '', 'claude', '', false]])
  })

  it('opens from the + menu, a space before it after a word', async () => {
    await type('tidy up')
    await act(async () => start())
    expect(field().textContent).toBe('tidy up $')
    expect(rows()).toHaveLength(4)
  })
})

describe('a pick', () => {
  it('is its words and one space, in place of what was typed', async () => {
    await type('use $gi')
    expect(lit()).toBe('GitHub')
    expect(await press('Enter')).toBe(true)
    expect(field().textContent).toBe('use @github ')
    expect(sheet()).toBeNull()
  })

  it('takes the space that stands there already', async () => {
    await type('use $pd for it', 7)
    await press('Tab')
    expect(field().textContent).toBe('use $pdf for it')
  })

  it('sends with Enter when nothing goes by that name', async () => {
    await type('echo $HOME')
    expect(rows()).toEqual([])
    expect(sheet()!.textContent).toContain('No skill or MCP server by that name')
    expect(await press('Enter')).toBe(false)
  })
})

describe('one that can’t be used', () => {
  it('opens its sign-in from its row, and is not put in the message', async () => {
    did.serverDo.mockResolvedValue({ ok: true, url: 'https://linear.app/sign-in' })
    await type('$lin')
    expect(await press('Enter')).toBe(true)
    expect(did.serverDo).toHaveBeenCalledWith('claude', 'E:/p', 'linear', 'signIn', '')
    expect(did.openPage).toHaveBeenCalledWith('https://linear.app/sign-in')
    expect(field().textContent).toBe('$lin')
    expect(row('linear').textContent).toContain('Sign in on the page that opened')
  })

  it('says that the sign-in failed, not to go on with it, and takes another try', async () => {
    did.serverDo.mockResolvedValue({ ok: true, url: 'https://linear.app/sign-in' })
    await type('$lin')
    await press('Enter')
    lists.servers = [item('@linear', { off: 'Sign-in failed', fix: 'signIn' })]
    await act(async () => root.render(<Box />))
    expect(row('linear').textContent).toContain('Sign-in failed')
    expect(row('linear').textContent).not.toContain('page that opened')
    let answer: (done: object) => void = () => {}
    did.serverDo.mockReturnValue(new Promise((resolve) => (answer = resolve)))
    await press('Enter')
    expect(row('linear').textContent).toContain('Opening its page')
    await act(async () => answer({ ok: true }))
  })

  it('says what went wrong with the step', async () => {
    did.serverDo.mockResolvedValue({ ok: false, error: 'It took too long' })
    await type('$lin')
    await act(async () => row('linear').click())
    expect(row('linear').textContent).toContain('It took too long')
  })

  it('opens its page in Settings where nothing can be done from here', async () => {
    lists.skills = [item('$old', { off: 'Off' })]
    await type('$old')
    await press('Enter')
    expect(did.askSettings).toHaveBeenCalledWith('skills', false)
    expect(did.serverDo).not.toHaveBeenCalled()
  })

  it('is there again when you come back from the page that opened', async () => {
    await type('$lin')
    await act(async () => field().blur())
    expect(sheet()).toBeNull()
    await act(async () => field().focus())
    expect(rows()).toEqual(['linear'])
  })
})

describe('with nothing to list', () => {
  it('says so in one line and leads to where one is added', async () => {
    lists.skills = []
    lists.servers = []
    await type('$')
    expect(rows()).toEqual(['Add a skill', 'Add an MCP server'])
    await press('ArrowDown')
    await press('Enter')
    expect(did.keepAgent).toHaveBeenCalledWith('claude')
    // With its form open: "Add" was pressed already.
    expect(did.askSettings).toHaveBeenCalledWith('connections', true)
  })
})
