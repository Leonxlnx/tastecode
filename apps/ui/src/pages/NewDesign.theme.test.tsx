// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { themesHost } from '../features/themes/themes.test-support'

// The window's shell with the real theme editor beside it: what "Ask an agent" there does to the
// New chat page. The server that keeps the themes is one in memory.
const line = vi.hoisted(() => ({ host: undefined as ReturnType<typeof themesHost> | undefined }))
vi.mock('../host', async (original) => {
  const real = await original<typeof import('../host')>()
  const { themesHost: make } = await import('../features/themes/themes.test-support')
  line.host ??= make()
  const { host, ...rest } = line.host.module
  return { ...real, ...rest, host: { ...real.host, ...host } }
})
vi.mock('../features/themes/shots', () => ({
  askShot: () => () => undefined,
  moveShot: () => () => undefined,
  shotKey: () => '',
}))
vi.mock(
  '../Settings',
  async () => (await import('../features/themes/settings.test-support')).settings,
)
const nothing = () => null
vi.mock('../Composer', () => ({
  Composer: ({ covered }: { covered?: boolean }) => (
    <form className="yl-chat" inert={covered}>
      <div className="yl-chat__field" contentEditable suppressContentEditableWarning />
    </form>
  ),
}))
vi.mock('../chat/ChatView', () => ({ ChatView: nothing }))
vi.mock('../chat/CodeBlock', () => ({ CodeBlock: nothing }))
vi.mock('../features/home/Home', () => ({ Home: nothing }))
vi.mock('../ChatList', () => ({ ChatList: nothing }))
vi.mock('../AgentsCard', () => ({ AgentsCard: nothing }))
vi.mock('../features/upgrade/NewLook', () => ({ NewLook: nothing }))
vi.mock('../Welcome', () => ({ Welcome: nothing }))
vi.mock('../ModuleNav', () => ({ ModuleNav: nothing }))
vi.mock('../Palette', () => ({ Palette: nothing }))
vi.mock('../features/sidebar/ConnectionLine', () => ({ ConnectionLine: nothing }))
vi.mock('../ZoomPill', () => ({ ZoomPill: nothing }))
vi.mock('../ImagePeek', () => ({ ImagePeek: nothing }))
vi.mock('../ProfileMenu', () => ({ ProfileMenu: nothing }))
vi.mock('../features/sidebar/UpdateRow', () => ({ UpdateRow: nothing }))
vi.mock('../WindowControls', () => ({ WindowControls: nothing }))
vi.mock('../Tip', () => ({ Tip: nothing }))

const { NewDesign } = await import('./NewDesign')
const look = await import('../theme')
const store = await import('../features/themes/store')
const editor = await import('../features/themes/editor')
// Loaded here, so the page has them at once when it asks.
await import('../features/themes/ThemeEditor')
await import('../features/themes/ThemeSample')

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const proto = HTMLElement.prototype as unknown as Record<string, unknown>
proto['getAnimations'] ??= () => []
proto['animate'] ??= () => ({ finished: Promise.resolve(), cancel() {} })
proto['showPopover'] ??= () => undefined
proto['hidePopover'] ??= () => undefined
// happy-dom types nothing: the words are put in the box as they are (chat/refill.ts).
document.execCommand = () => false

let root: Root
let page: HTMLElement

beforeEach(() => {
  localStorage.clear()
  localStorage.setItem('yolren.theme', 'dark')
  page = document.createElement('div')
  document.body.append(page)
  root = createRoot(page)
})
afterEach(async () => {
  await act(async () => root.unmount())
  document.body.innerHTML = ''
})

const box = () => page.querySelector('.yl-page[data-on] .yl-chat__field')!
const seen = (check: () => void) => act(() => vi.waitFor(check))

it('has the words for the agent in New chat’s box, also from under the editor’s example', async () => {
  look.startTheme()
  store.startThemes()
  await act(async () => root.render(<NewDesign />))
  await act(async () => {
    await editor.makeOwnTheme((await store.themeById('signal'))!)
    await editor.saveEditor()
  })
  await seen(() => expect(page.querySelector('.yl-tune__ask button')).toBeTruthy())
  // A new colour for the text shows itself on the Chat example.
  await act(async () => {
    const input = page.querySelector<HTMLInputElement>('input[aria-label="Text colour"]')!
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(
      input,
      '#f0f4f8',
    )
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  expect(page.querySelector('.yl-sample')).toBeTruthy()
  expect(box().closest('[inert]')).toBeTruthy()

  await act(async () => {
    page.querySelector<HTMLButtonElement>('.yl-tune__ask button')!.click()
    await vi.waitFor(() => expect(editor.editorView()!.scene).toBe('start'))
  })
  await seen(() => expect(box().textContent).toContain('Help me with my theme “My Signal”.'))
  expect(page.querySelector('.yl-sample')).toBeNull()
  expect(document.activeElement).toBe(box())

  // The words stay in sight: the next colour does not put the example back over them.
  act(() => editor.turnToScene('chat', true))
  expect(page.querySelector('.yl-sample')).toBeNull()
})
