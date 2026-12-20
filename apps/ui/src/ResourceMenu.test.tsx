// @vitest-environment happy-dom
/**
 * With Yolren's @ mentions a typed @ lists files (MentionMenu.tsx): the MCP servers sheet opens
 * only for the @ the + menu's MCP servers row puts in, and a typed $ still lists skills.
 */
import { act, useRef } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

vi.mock('./SlashMenu', () => ({
  SlashMenu: ({ open, kind }: { open: boolean; kind?: { label: string } }) =>
    open ? <div className="sheet">{kind?.label}</div> : null,
}))
const asked = vi.hoisted(() => vi.fn())
vi.mock('./features/composer/resources', () => ({
  askResources: asked,
  useResources: () => ({
    items: [
      { token: '@github', name: 'github', description: 'GitHub', scope: 'Project' },
      { token: '$tidy', name: 'tidy', description: 'Tidy up', scope: 'Personal' },
    ],
    loading: false,
  }),
}))

const { useResourceMenu } = await import('./ResourceMenu')

let start: (to: '$' | '@') => void = () => {}
let serving: () => boolean = () => false
// The folder the chat works in; null: a "No folder" chat.
let folder: string | null = 'E:/p'

function Box() {
  const field = useRef<HTMLDivElement>(null)
  const form = useRef<HTMLFormElement>(null)
  const menu = useResourceMenu({
    field,
    form,
    cwd: folder,
    agent: 'claude',
    place: () => {
      const range = document.createRange()
      range.selectNodeContents(field.current!)
      range.collapse(false)
      return range
    },
  })
  start = menu.start
  serving = menu.serving
  return (
    <form ref={form}>
      <div ref={field} contentEditable />
      {menu.menu}
    </form>
  )
}

let root: Root
let shell: HTMLElement
const field = () => shell.querySelector<HTMLElement>('[contenteditable]')!
const sheet = () => shell.querySelector('.sheet')?.textContent ?? null

beforeEach(async () => {
  folder = 'E:/p'
  asked.mockClear()
  shell = document.createElement('div')
  document.body.append(shell)
  root = createRoot(shell)
  await act(async () => root.render(<Box />))
  document.execCommand = ((command: string, _ui: boolean, text?: string) => {
    if (command !== 'insertText' || !text) return false
    const range = getSelection()!.getRangeAt(0)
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

async function type(text: string) {
  await act(async () => {
    field().textContent = text
    const caret = document.createRange()
    caret.setStart(field().firstChild!, text.length)
    caret.collapse(true)
    getSelection()!.removeAllRanges()
    getSelection()!.addRange(caret)
    field().dispatchEvent(new Event('input', { bubbles: true }))
  })
}

describe('the $ and @ sheet beside the @ mentions', () => {
  it('lists no MCP servers for a typed @', async () => {
    await type('look at @git')
    expect(sheet()).toBeNull()
    expect(serving()).toBe(false)
  })

  it('still lists skills for a typed $', async () => {
    await type('use $ti')
    expect(sheet()).toBe('Skills')
  })

  it('lists the skills for a typed $ in a chat with no folder, and asks for them', async () => {
    folder = null
    await act(async () => root.render(<Box />))
    await type('use $ti')
    expect(sheet()).toBe('Skills')
    expect(asked).toHaveBeenCalledWith('skills', '', 'claude', '')
    await type('look at @git')
    expect(sheet()).toBeNull()
  })

  it("lists MCP servers for the + menu's @, until it is gone", async () => {
    await act(async () => start('@'))
    expect(serving()).toBe(true)
    expect(sheet()).toBe('MCP servers')
    await type('plain words')
    expect(serving()).toBe(false)
    expect(sheet()).toBeNull()
  })
})
