// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { ClientMessage, EditorInfo, EditorProblem } from '@yolren/contracts'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  sent: [] as unknown[],
  editors: [] as unknown[],
  problem: undefined as string | undefined,
  revealed: [] as string[],
  notices: [] as string[],
}))
vi.mock('../../host', () => ({
  host: { available: true },
  request: async (make: (id: string) => ClientMessage) => {
    const message = make('q')
    state.sent.push(message)
    if (message.type === 'editors.list')
      return { type: 'editors.listed', id: 'q', editors: state.editors as EditorInfo[] }
    return {
      type: 'editor.opened',
      id: 'q',
      ...(state.problem ? { problem: state.problem as EditorProblem } : {}),
    }
  },
  revealEntry: (path: string) => state.revealed.push(path),
}))
// happy-dom has no popovers.
vi.mock('../../Tip', () => ({ Tip: () => null }))
vi.mock('../sidebar/store', () => ({ sayNotice: (text: string) => state.notices.push(text) }))

beforeEach(() => {
  vi.resetModules()
  localStorage.clear()
  Object.assign(state, {
    sent: [],
    editors: [
      { id: 'vscode', name: 'VS Code' },
      { id: 'zed', name: 'Zed' },
    ],
    problem: undefined,
    revealed: [],
    notices: [],
  })
})
afterEach(cleanup)

const show = async () => {
  const { FolderChip } = await import('./FolderChip')
  // A menu opens in the window's own root.
  render(
    <div className="nd">
      <FolderChip name="shop" folder="/work/shop" />
    </div>,
  )
  await act(async () => {})
}
const press = async (name: RegExp) => {
  fireEvent.click(screen.getByRole('button', { name: 'Folder: shop' }))
  const row = await screen.findByText(name)
  await act(async () => void fireEvent.click(row))
}
const opened = () =>
  state.sent.filter((one) => (one as ClientMessage).type === 'editor.open') as ClientMessage[]

describe('the folder in a chat’s header', () => {
  it('opens in the editor picked, which is first from then on', async () => {
    await show()
    await press(/^Zed$/)
    expect(opened()).toEqual([{ type: 'editor.open', id: 'q', editor: 'zed', root: '/work/shop' }])
    expect(localStorage.getItem('yolren.editor')).toBe('zed')
    const { openInEditor } = await import('./editors')
    await openInEditor({ root: '/work/shop', file: '/work/shop/a.ts', line: 3 })
    expect(opened()[1]).toMatchObject({ editor: 'zed', file: '/work/shop/a.ts', line: 3 })
  })

  it('still shows the folder where no editor is installed', async () => {
    state.editors = []
    await show()
    await press(/Finder|Explorer|Show in folder/)
    expect(state.revealed).toEqual(['/work/shop'])
    const { openInEditor } = await import('./editors')
    await openInEditor({ root: '/work/shop' })
    expect(state.notices).toEqual(['No code editor was found on this computer.'])
  })

  it('says so when it could not open, and does not remember that editor', async () => {
    state.problem = 'gone'
    await show()
    await press(/^VS Code$/)
    expect(state.notices).toEqual(['That folder is no longer there.'])
    expect(localStorage.getItem('yolren.editor')).toBeNull()
  })
})
